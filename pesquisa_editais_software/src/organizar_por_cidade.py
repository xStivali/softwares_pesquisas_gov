"""Organiza os documentos baixados sem alterar seu conteúdo."""
import collections
import hashlib
import json
import pathlib
import re
import sys
import zipfile

from openpyxl import load_workbook
from pesquisar import ROOT, CITIES

DOWNLOADS = (ROOT / "editais_baixados").resolve()
MUNICIPAL = {
    "vgs": "Vargem Grande do Sul",
    "prata": "Águas da Prata",
    "jardim": "Santo Antônio do Jardim",
    "mococa": "Mococa",
}


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    workspace = ROOT.parent.resolve()
    assert DOWNLOADS.is_relative_to(workspace)
    cities = {city for city, _ in CITIES.values()}
    records = json.loads((ROOT / "pncp_verificados.json").read_text(encoding="utf-8"))
    by_id = {d["numero_controle_pncp"]: d["municipio_nome"] for d in records}
    plans = []
    for source in DOWNLOADS.iterdir():
        if not source.is_file():
            continue
        stem = source.stem
        match = re.match(r"^(\d{14})_(\d{4})_(\d+)(?:_|$)", stem)
        if match:
            cnpj, year, seq = match.groups()
            city = by_id[f"{cnpj}-1-{int(seq):06d}/{year}"]
        elif stem.startswith("municipal_"):
            city = MUNICIPAL[stem.split("_")[1]]
        elif stem.startswith("pocos_"):
            city = "Poços de Caldas"
        else:
            raise ValueError(f"Origem não identificada: {source.name}")
        assert city in cities
        destination = (DOWNLOADS / city / source.name).resolve()
        assert source.resolve().is_relative_to(DOWNLOADS)
        assert destination.is_relative_to(DOWNLOADS)
        if destination.exists():
            raise FileExistsError(f"Destino já existe: {destination}")
        plans.append((source, destination, digest(source)))

    for city in sorted(cities):
        destination = (DOWNLOADS / city).resolve()
        assert destination.is_relative_to(DOWNLOADS)
        destination.mkdir(exist_ok=True)

    paths = {}
    for source, destination, original_hash in plans:
        old_relative = source.relative_to(ROOT).as_posix()
        source.rename(destination)
        assert digest(destination) == original_hash
        assert not source.exists()
        paths[old_relative] = destination.relative_to(ROOT).as_posix()

    def rewrite(value):
        if isinstance(value, dict):
            return {k: rewrite(v) for k, v in value.items()}
        if isinstance(value, list):
            return [rewrite(v) for v in value]
        if isinstance(value, str):
            return paths.get(value.replace("\\", "/"), value)
        return value

    changed = []
    for path in ROOT.glob("*.json"):
        original = json.loads(path.read_text(encoding="utf-8"))
        updated = rewrite(original)
        if original != updated:
            path.write_text(json.dumps(updated, ensure_ascii=False, indent=2), encoding="utf-8")
            changed.append(path.name)

    workbook_path = ROOT / "Listagem_Editais_Software_Regiao_2021-2026.xlsx"
    wb = load_workbook(workbook_path)
    cell_updates = 0
    for ws in wb:
        for row in ws:
            for cell in row:
                if isinstance(cell.value, str):
                    updated = rewrite(cell.value)
                    if cell.value != updated:
                        cell.value = updated
                        cell_updates += 1
    wb.save(workbook_path)

    report_path = ROOT / "Relatorio_Editais_Software_Regiao_2021-2026.md"
    report = report_path.read_text(encoding="utf-8")
    note = "Os documentos baixados estão organizados por município nas nove pastas dentro de `editais_baixados/`."
    if note not in report:
        report_path.write_text(report.rstrip() + "\n\n" + note + "\n", encoding="utf-8")

    package = ROOT / "Editais_Software_Regiao_2021-2026_Documentos.zip"
    temporary = ROOT / "Editais_Software_Regiao_2021-2026_Documentos.organizando.zip"
    pdfs = sorted(DOWNLOADS.glob("*/*.pdf"))
    with zipfile.ZipFile(temporary, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name in [workbook_path.name, report_path.name, "listagem_consolidada.json"]:
            archive.write(ROOT / name, name)
        for path in pdfs:
            archive.write(path, path.relative_to(ROOT).as_posix())
    with zipfile.ZipFile(temporary) as archive:
        assert archive.testzip() is None
        assert len([n for n in archive.namelist() if n.endswith(".pdf")]) == len(pdfs)
    assert package.resolve().is_relative_to(workspace)
    temporary.replace(package)

    consolidated = json.loads((ROOT / "listagem_consolidada.json").read_text(encoding="utf-8"))
    for row in consolidated:
        if row.get("pdf_local"):
            path = (ROOT / row["pdf_local"]).resolve()
            assert path.is_relative_to(DOWNLOADS)
            assert path.exists()
            assert path.parent.name == row["municipio"]
    assert not any(p.is_file() for p in DOWNLOADS.iterdir())
    assert {p.name for p in DOWNLOADS.iterdir() if p.is_dir()} == cities
    assert len(pdfs) == sum(p.suffix.lower() == ".pdf" for p, _, _ in plans)
    counts = collections.Counter(p.parent.name for p in pdfs)
    print(json.dumps({"arquivos_movidos": len(plans), "pdfs": len(pdfs), "pastas": dict(sorted(counts.items())), "referencias_json_atualizadas": changed, "celulas_planilha_atualizadas": cell_updates, "zip": str(package)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
