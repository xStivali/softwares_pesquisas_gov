"""Pesquisa documental em fontes publicas; nao altera sistemas externos."""
import concurrent.futures
import hashlib
import html
import json
import pathlib
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from html.parser import HTMLParser

ROOT = pathlib.Path(__file__).resolve().parent
CACHE = ROOT / "fontes"
CACHE.mkdir(exist_ok=True)
CITIES = {
    "3549102": ("São João da Boa Vista", "SP"),
    "3500303": ("Aguaí", "SP"),
    "3556404": ("Vargem Grande do Sul", "SP"),
    "3530508": ("Mococa", "SP"),
    "3508702": ("Caconde", "SP"),
    "3500402": ("Águas da Prata", "SP"),
    "3102605": ("Andradas", "MG"),
    "3151800": ("Poços de Caldas", "MG"),
    "3548104": ("Santo Antônio do Jardim", "SP"),
}


def norm(text):
    return "".join(c for c in unicodedata.normalize("NFKD", text or "") if not unicodedata.combining(c)).lower()


def fetch(url, binary=False, refresh=False):
    key = hashlib.sha256(url.encode()).hexdigest()[:24]
    dest = CACHE / (key + (".bin" if binary else ".txt"))
    if dest.exists() and not refresh:
        raw = dest.read_bytes()
    else:
        last = None
        for attempt in range(3):
            try:
                request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0", "Accept": "*/*"})
                with urllib.request.urlopen(request, timeout=35) as response:
                    raw = response.read()
                    charset = response.headers.get_content_charset() or "utf-8"
                    if not binary:
                        raw = raw.decode(charset, "replace").encode("utf-8")
                    (CACHE / (key + ".meta.json")).write_text(json.dumps({"url": url, "url_final": response.url, "status": response.status, "consultado": "2026-11-30", "content_type": response.headers.get("Content-Type")}, ensure_ascii=False, indent=2), encoding="utf-8")
                dest.write_bytes(raw)
                break
            except Exception as exc:
                last = exc
                if isinstance(exc, urllib.error.HTTPError) and exc.code in (400, 401, 403, 404, 422):
                    raise
                time.sleep(0.5 * (attempt + 1))
        else:
            raise last
    return raw if binary else raw.decode("utf-8", "replace")


class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links, self.text, self.forms = [], [], []
        self.anchor = None
        self.anchor_text = []
        self.ignore = 0

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag in ("script", "style"):
            self.ignore += 1
        if tag == "a":
            self.anchor = attrs.get("href")
            self.anchor_text = []
        if tag in ("form", "input", "select", "option"):
            self.forms.append((tag, attrs))

    def handle_data(self, data):
        if not self.ignore:
            self.text.append(data)
            if self.anchor:
                self.anchor_text.append(data)

    def handle_endtag(self, tag):
        if tag in ("script", "style"):
            self.ignore = max(0, self.ignore - 1)
        if tag == "a" and self.anchor:
            self.links.append((self.anchor, re.sub(r"\s+", " ", " ".join(self.anchor_text)).strip()))
            self.anchor = None


def page(url):
    raw = fetch(url)
    parsed = Page()
    parsed.feed(raw)
    return parsed, raw


def collect_query(code, query):
    rows = []
    page_num = 1
    while True:
        params = {"q": query, "tipos_documento": "edital", "ordenacao": "-data", "pagina": page_num, "tam_pagina": 50, "municipios": code}
        url = "https://pncp.gov.br/api/search/?" + urllib.parse.urlencode(params)
        try:
            data = json.loads(fetch(url))
        except Exception:
            params.pop("ordenacao")
            alternate = "https://pncp.gov.br/api/search/?" + urllib.parse.urlencode(params)
            try:
                data = json.loads(fetch(alternate))
                url = alternate
            except Exception as exc:
                return rows, {"municipio": CITIES[code][0], "termo": query, "pagina": page_num, "url": alternate, "erro": str(exc)}
        for item in data.get("items", []):
            if item.get("codigo_ibge") != code:
                continue
            publication = (item.get("data_publicacao_pncp") or "")[:10]
            if "2021-11-30" <= publication <= "2026-11-30":
                item["termo_pesquisa"] = query
                item["fonte_consulta"] = url
                rows.append(item)
        total = data.get("total", 0)
        if page_num * 50 >= total or not data.get("items"):
            break
        page_num += 1
    return rows, {"municipio": CITIES[code][0], "termo": query, "total_busca": total, "paginas": page_num, "incluidos_intervalo": len(rows), "url": url}


def likely(item):
    text = norm(item.get("description", ""))
    positive = r"software|sistema.{0,50}(gestao|informatiz|integrado|contabil|previdenci|legislativ|tribut|administr|financeir)|sistemas?\s+(informatiz)|siafic|plataforma.{0,60}(gestao|digital|process|saude|eletron)|desenvolvimento.{0,50}(sistema|aplicativ)|processos?\s+(eletron|digit)|portal.{0,40}(transparen|institucion|eletron)|informatizac"
    return bool(re.search(positive, text))


def collect():
    queries = ["software", "sistema", "SIAFIC", "desenvolvimento", "informatizado", "plataforma", "licenciamento"]
    all_rows, logs = {}, []
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        futures = {pool.submit(collect_query, code, query): (code, query) for code in CITIES for query in queries}
        for future in concurrent.futures.as_completed(futures):
            rows, log = future.result()
            logs.append(log)
            for item in rows:
                key = item["numero_controle_pncp"]
                if key not in all_rows:
                    item["termos_pesquisa"] = [item.pop("termo_pesquisa")]
                    all_rows[key] = item
                else:
                    all_rows[key]["termos_pesquisa"].append(item["termo_pesquisa"])
            print(json.dumps(log, ensure_ascii=False), flush=True)
    all_items = list(all_rows.values())
    candidates = sorted([item for item in all_items if likely(item)], key=lambda x: (x["codigo_ibge"], x.get("data_publicacao_pncp", "")), reverse=True)
    (ROOT / "pncp_todos_resultados.json").write_text(json.dumps(all_items, ensure_ascii=False, indent=2), encoding="utf-8")
    (ROOT / "pncp_candidatos.json").write_text(json.dumps(candidates, ensure_ascii=False, indent=2), encoding="utf-8")
    (ROOT / "registro_buscas_pncp.json").write_text(json.dumps(logs, ensure_ascii=False, indent=2), encoding="utf-8")
    print("TOTAL_UNICOS", len(all_items), "CANDIDATOS", len(candidates), flush=True)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    if len(sys.argv) > 1 and sys.argv[1] == "collect":
        collect()
