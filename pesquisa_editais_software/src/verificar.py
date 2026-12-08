import concurrent.futures
import io
import json
import pathlib
import re
import sys

from pypdf import PdfReader
from pesquisar import ROOT, fetch, norm

# Seleção por objeto, eliminando licenças de prateleira, materiais e serviços sem software como objeto principal.
SELECT = {
    "46429379000150": "2024/142 2025/208 2025/235 2026/20 2026/154 2026/180",
    "59766774000170": "2024/1 2024/6 2025/16 2025/69 2026/35",
    "05774894000190": "2025/3 2025/4 2025/5 2025/6",
    "54682836000142": "2026/12 2026/54",
    "46425229000179": "2024/1 2024/37 2025/67",
    "46248837000155": "2024/369 2024/952 2024/3685 2025/16 2025/617 2025/1219 2026/149 2026/1653 2026/2867 2026/3839",
    "09183761000109": "2025/2 2025/38",
    "54683818000185": "2025/7 2025/13",
    "17884412000134": "2024/39 2024/153 2024/1085 2024/1087 2024/1160 2025/1152 2025/1155 2025/1375 2026/281 2026/727 2026/773 2026/775 2026/1005",
    "19031366000156": "2024/5",
    "04949250000123": "2025/7",
    "07794444000195": "2026/9",
    "45767829000152": "2024/79 2024/117 2024/131 2024/132 2024/145 2025/140 2026/10 2026/36 2026/98",
    "44763928000101": "2024/223 2024/953 2024/1010 2024/1449 2025/343 2026/34 2026/141 2026/186",
    "49387640000195": "2026/4",
    "18629840000183": "2024/72 2024/86 2024/222 2024/297 2025/178 2026/80",
    "17851361000144": "2024/52 2024/155 2024/161 2024/204 2025/117 2025/147 2026/48",
    "21401757000167": "2024/41 2026/52",
    "17416579000170": "2026/2 2026/21 2026/23",
}
PRIORITY = {
    "46429379000150-1-000208/2025", "46429379000150-1-000235/2025",
    "46429379000150-1-000154/2026", "46429379000150-1-000180/2026",
    "54682836000142-1-000054/2026", "05774894000190-1-000004/2025",
    "46248837000155-1-003839/2026", "46248837000155-1-000149/2026",
    "17884412000134-1-001087/2024", "17884412000134-1-001160/2024",
    "17884412000134-1-000773/2026", "04949250000123-1-000007/2025",
    "18629840000183-1-000080/2026", "18629840000183-1-000297/2024",
    "21401757000167-1-000052/2026", "17416579000170-1-000021/2026",
    "45767829000152-1-000079/2024", "45767829000152-1-000117/2024",
    "44763928000101-1-000034/2026", "46425229000179-1-000037/2024",
    "17851361000144-1-000204/2024",
}
DOCS = ROOT / "editais_baixados"
DOCS.mkdir(exist_ok=True)


def verify(item):
    item = dict(item)
    cnpj, year, seq = item["orgao_cnpj"], item["ano"], item["numero_sequencial"]
    base = f"https://pncp.gov.br/api/pncp/v1/orgaos/{cnpj}/compras/{year}/{seq}"
    detail_url = f"https://pncp.gov.br/api/consulta/v1/orgaos/{cnpj}/compras/{year}/{seq}"
    errors = []
    try:
        item["detalhe_oficial"] = json.loads(fetch(detail_url))
        item["url_detalhe_oficial"] = detail_url
    except Exception as exc:
        errors.append("Dados completos: " + str(exc))
    try:
        item["arquivos_oficiais"] = json.loads(fetch(base + "/arquivos"))
    except Exception as exc:
        errors.append("Anexos: " + str(exc))
    if item["numero_controle_pncp"] in PRIORITY:
        files = item.get("arquivos_oficiais", [])
        choices = [f for f in files if f.get("statusAtivo", True) and (f.get("tipoDocumentoId") == 2 or "edital" in norm(f.get("titulo", "")))]
        if not choices:
            choices = [f for f in files if f.get("tipoDocumentoId") == 4]
        if choices:
            choice = sorted(choices, key=lambda f: f.get("sequencialDocumento", 0))[-1]
            file_url = choice.get("url")
            try:
                raw = fetch(file_url, binary=True)
                if not raw.startswith(b"%PDF"):
                    raise ValueError("Arquivo retornado não é PDF")
                dest = DOCS / f"{cnpj}_{year}_{seq}.pdf"
                dest.write_bytes(raw)
                reader = PdfReader(io.BytesIO(raw))
                text = "\n\n".join(f"PÁGINA {i}\n{p.extract_text()}" for i, p in enumerate(reader.pages, 1))
                dest.with_suffix(".txt").write_text(text, encoding="utf-8")
                item["pdf_baixado"] = str(dest.relative_to(ROOT))
                item["pdf_url"] = file_url
                item["pdf_paginas"] = len(reader.pages)
                snippets = []
                for pattern in [r"preg[aã]o.{0,100}", r"processo.{0,90}", r"prova de conceito.{0,350}", r"[0-9]+.{0,10}meses", r"desenvolvimento.{0,170}", r"implanta[cç][aã]o.{0,160}"]:
                    snippets.extend(m.group(0) for m in list(re.finditer(pattern, text, re.I))[:3])
                item["trechos_pdf"] = snippets
            except Exception as exc:
                errors.append("Download/leitura do PDF: " + str(exc))
    item["erros_verificacao"] = errors
    return item


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    rows = json.loads((ROOT / "pncp_todos_resultados.json").read_text(encoding="utf-8"))
    allowed = {f"{cnpj}-1-{int(code.split('/')[1]):06d}/{code.split('/')[0]}" for cnpj, codes in SELECT.items() for code in codes.split()}
    selected = [d for d in rows if d["numero_controle_pncp"] in allowed]
    missing = sorted(allowed - {d["numero_controle_pncp"] for d in selected})
    print("SELECIONADOS", len(selected), "AUSENTES", missing, flush=True)
    verified = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        for item in pool.map(verify, selected):
            verified.append(item)
            print(item["numero_controle_pncp"], "dados", bool(item.get("detalhe_oficial")), "anexos", len(item.get("arquivos_oficiais", [])), "pdf", item.get("pdf_paginas"), "erros", item.get("erros_verificacao"), flush=True)
    (ROOT / "pncp_verificados.json").write_text(json.dumps(verified, ensure_ascii=False, indent=2), encoding="utf-8")
    print("VERIFICADOS", len(verified), flush=True)


if __name__ == "__main__":
    main()
