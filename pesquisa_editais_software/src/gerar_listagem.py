"""Monta a listagem a partir das fontes documentais preservadas na pesquisa."""
import collections
import datetime
import json
import pathlib
import re
import sys

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.worksheet.table import Table, TableStyleInfo
from pesquisar import ROOT, CITIES, norm

TODAY = "2026-11-30"
CITY_KEY = {"vgs": "Vargem Grande do Sul", "prata": "Águas da Prata", "jardim": "Santo Antônio do Jardim", "mococa": "Mococa"}
MERGE_PNCP = {
    "46248837000155-1-000149/2026": "46248837000155-1-003839/2026",
    "17884412000134-1-001085/2024": "17884412000134-1-001160/2024",
    "17884412000134-1-001087/2024": "17884412000134-1-001160/2024",
    "17884412000134-1-000775/2026": "17884412000134-1-000773/2026",
    "17884412000134-1-000153/2024": "17884412000134-1-000039/2024",
    "59766774000170-1-000069/2025": "46429379000150-1-000208/2025",
}
MERGE_MUNICIPAL = {
    ("vgs", "1844"): "46248837000155-1-003839/2026",
    ("vgs", "1684"): "46248837000155-1-000016/2025",
    ("vgs", "1598"): "46248837000155-1-000369/2024",
    ("vgs", "1697"): "09183761000109-1-000002/2025",
    ("mococa", "1321"): "44763928000101-1-000034/2026",
    ("mococa", "1213"): "44763928000101-1-001010/2024",
    ("mococa", "1234"): "44763928000101-1-001449/2024",
    ("mococa", "1329"): "44763928000101-1-000186/2026",
}
EXTRA_MUNICIPAL = {
    ("vgs", "624"), ("prata", "632"), ("prata", "365"), ("prata", "340"),
    ("prata", "294"), ("prata", "627"), ("prata", "638"),
    ("jardim", "450"), ("jardim", "323"), ("jardim", "231"),
    ("jardim", "182"), ("jardim", "326"), ("jardim", "402"),
    ("vgs", "986"),
}
GENERIC_IDS = {
    "44763928000101-1-000223/2024", "44763928000101-1-000953/2024", "44763928000101-1-000141/2026",
}
CONFIRMED = {
    "46429379000150-1-000208/2025": ("Pregão Eletrônico 065/2025", "2923/2025"),
    "46248837000155-1-003839/2026": ("Pregão Eletrônico 013/2026 — consolidado após retificação", "027/2026"),
    "17884412000134-1-001160/2024": ("Pregão Eletrônico 097/2024-A — republicação", "189/2024-A"),
    "17884412000134-1-000773/2026": ("Pregão Eletrônico 063/2026", "114/2026"),
    "17884412000134-1-000039/2024": ("Pregão Eletrônico 028/2024", "055/2024"),
    "54682836000142-1-000054/2026": ("Pregão Eletrônico 002/2026 — retificação 001", "050/2026"),
    "46429379000150-1-000235/2025": ("Pregão Eletrônico 082/2025", "12486/2025"),
    "46429379000150-1-000154/2026": ("Pregão Eletrônico 063/2026", "1000081/2026"),
    "46429379000150-1-000180/2026": ("Pregão Eletrônico 072/2026", "25-000018/2026"),
    "21401757000167-1-000052/2026": ("Pregão Eletrônico 009/2026", "051/2026"),
    "17416579000170-1-000021/2026": ("Pregão Eletrônico 002-IASM/2026", "019/2026"),
    "18629840000183-1-000080/2026": ("Pregão Eletrônico 058-SMAGP/2026", "101/2026 — compras 094/2026"),
    "46425229000179-1-000037/2024": ("Pregão Eletrônico 026/2024", ""),
    "45767829000152-1-000079/2024": ("Pregão Eletrônico 0012/2024", "0053/2024"),
    "45767829000152-1-000117/2024": ("Pregão Eletrônico 0023/2024", "00115/2024"),
    "04949250000123-1-000007/2025": ("Pregão Eletrônico 001/2025", "199/2025"),
}


def brdate(value):
    value = (value or "")[:10]
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        return value[8:10] + "/" + value[5:7] + "/" + value[:4]
    return value


def iso_from_br(value):
    if re.fullmatch(r"\d{2}/\d{2}/\d{4}", value or ""):
        return value[6:] + "-" + value[3:5] + "-" + value[:2]
    return ""


def category(text):
    t = norm(text)
    if "censo previdenciario" in t and "desenvolvimento" in t:
        return "Censo previdenciário — software e aplicativo", "Desenvolvimento expresso"
    if "gestao publica" in t or "siafic" in t or "gestao adm" in t or "sistema administrativo e sistema de transparencia" in t or "administracao publica" in t:
        return "Gestão pública integrada / ERP / SIAFIC", "Alta"
    if "saude" in t or "samu" in t:
        return "Saúde pública / SAMU", "Módulo do anexo"
    if "terceiro setor" in t or "organizacoes da sociedade civil" in t or "oscip" in t or "repasse" in t:
        return "Terceiro setor / prestação de contas / AUDESP", "Módulo do anexo"
    if "assistencia social" in t or "socioassistencial" in t or "gesuas" in t:
        return "Assistência social / SUAS", "Módulo do anexo"
    if "legislativ" in t or "processos administrativos e judiciais" in t or "gestao documental" in t:
        return "Processos legislativos / gestão documental", "Módulo do anexo"
    if "ouvidoria" in t or "e-sic" in t or "imprensa oficial" in t or "diario oficial" in t:
        return "Ouvidoria / e-SIC / publicação oficial", "Módulo do anexo"
    if "ponto" in t or "frequencia" in t or "consigna" in t:
        return "RH / ponto / frequência / consignações", "Módulo do anexo"
    if "previdenci" in t or "previdencia" in t or "investimentos para regimes" in t:
        return "Previdência / investimentos do RPPS", "Módulo do anexo"
    if "academica" in t or "escolar" in t or "avaliacoes" in t:
        return "Educação / gestão acadêmica / avaliações", "Módulo do anexo"
    if "valor adicionado" in t or "vaf" in t:
        return "Tributário / VAF", "Módulo do anexo"
    if "licitat" in t or "licitac" in t or "contratacoes publicas" in t or "cestas de preco" in t:
        return "Compras / licitações / contratos / pesquisa de preços", "Módulo do anexo"
    if "agua" in t or "leituras" in t or "gestao comercial" in t:
        return "Saneamento / leitura / faturamento / qualidade da água", "Módulo do anexo"
    if "obras" in t:
        return "Obras públicas / orçamento de obras", "Complementar"
    if "liquidacao de guias" in t:
        return "Receitas / geração e liquidação de guias", "Módulo do anexo"
    if "transito" in t or "multas" in t or "automotiv" in t or "frota" in t:
        return "Trânsito / multas / frota", "Complementar"
    if "esport" in t:
        return "Gestão esportiva", "Complementar"
    if "whatsapp" in t:
        return "Atendimento ao cidadão / WhatsApp / IA", "Complementar"
    if "controle interno" in t:
        return "Controle interno", "Módulo do anexo"
    return "Software — escopo a detalhar", "A confirmar"


def doc_choice(files):
    usable = [d for d in files if d.get("statusAtivo", True)]
    reject = r"homolog|adjudic|ata\b|suspens|impugn|respost|diligenc|convoc|vencedor|resultado|contrato|apostil|extrato|decis|despach|comunic|^comu|^dom"
    editals = [d for d in usable if (d.get("tipoDocumentoId") == 2 or "edital" in norm(d.get("titulo", ""))) and not re.search(reject, norm(d.get("titulo", "")))]
    if editals:
        return sorted(editals, key=lambda d: d.get("sequencialDocumento", 0))[-1]
    refs = [d for d in usable if d.get("tipoDocumentoId") == 4 or "referencia" in norm(d.get("titulo", ""))]
    return refs[0] if refs else (usable[0] if usable else {})


def pncp_row(item):
    detail = item.get("detalhe_oficial", {})
    obj = detail.get("objetoCompra") or item["description"]
    cat, adherence = category(obj)
    if item['numero_controle_pncp'] == '17884412000134-1-000773/2026':
        cat, adherence = "Cadastro municipal / gestão SaaS / integração de bases", "Complementar"
    files = item.get("arquivos_oficiais", [])
    selected = doc_choice(files)
    estimated = detail.get("valorTotalEstimado", item.get("valor_total_estimado"))
    awarded = detail.get("valorTotalHomologado", item.get("valor_total_homologado"))
    end = detail.get("dataEncerramentoProposta") or item.get("data_fim_recebimento_propostas") or item.get("data_fim_vigencia") or ""
    publication = detail.get("dataPublicacaoPncp") or item.get("data_publicacao_pncp", "")
    title, process = CONFIRMED.get(item["numero_controle_pncp"], (item["title"], detail.get("processo", "")))
    result_docs = [f for f in files if re.search(r"homolog|adjudic", norm(f.get("titulo", "")))]
    if item.get("cancelado") or detail.get("situacaoCompraId") in (2, 3, 4):
        status = "Cancelamento/suspensão informado — conferir documentos"
    elif result_docs:
        status = "Documento de resultado publicado — conferir resultado"
    elif end and end[:10] < TODAY:
        status = "Prazo de propostas cadastrado encerrado"
    elif end and end[:10] >= TODAY:
        status = "Prazo cadastrado vigente — confirmar aviso mais recente"
    else:
        status = "Prazo não identificado; não tratado como oportunidade aberta"
    kind = "Edital" if str(item.get("tipo_id")) == "1" else "Contratação direta / aviso"
    observations = []
    if estimated == 0 or estimated is None:
        observations.append("Valor estimado não divulgado ou zero no cadastro; não indica contratação gratuita.")
    if item.get("erros_verificacao"):
        observations.append("Dados do índice oficial PNCP e lista de anexos; consulta detalhada limitada por erro de acesso/429.")
    if item["numero_controle_pncp"] in GENERIC_IDS:
        observations.append("Objeto genérico; não permite confirmar semelhança com gestão pública antes da leitura dos itens/termo.")
        kind = "Escopo a confirmar"
    if "serpro" in norm(obj) or str(item.get("modalidade_licitacao_id")) == "9":
        observations.append("Contratação direta/inexigibilidade: referência de demanda, sem disputa aberta presumida.")
    if item["numero_controle_pncp"] == "46248837000155-1-003839/2026":
        observations.append("Substitui a publicação de março (PNCP sequencial 149); PDF confirma PE 013/2026, Processo 027/2026. Cadastro usa número do processo. Valor no PDF consolidado: R$ 4.147.365,70; índice PNCP: R$ 4.147.356,74.")
    if item["numero_controle_pncp"] == "17884412000134-1-001160/2024":
        observations.append("Cadastros PNCP 1085, 1087 e 1160 consolidados como versões do PE 097/2024, Processo 189/2024.")
    if item["numero_controle_pncp"] == "46429379000150-1-000208/2025":
        observations.append("PDF completo retificado confirma gestão pública; edital também aparece no cadastro UNIFAE. Ata de homologação de 31/10/2025: SMARAPD Informática Ltda., R$ 7.260.000,00.")
    if item["numero_controle_pncp"] == "54682836000142-1-000054/2026":
        observations.append("Retificação 001 publicada em 17/11/2026. PDF, página 2: propostas de 18/11/2026 8h até 03/12/2026 8h; sessão 03/12/2026 8h30. Valor estimado no PDF: R$ 165.243,90. Previsão vigente conforme documentos consultados em 30/11/2026.")
        status = "Prazo previsto vigente: 03/12/2026 às 8h; confirmado na retificação 001"
    if item["numero_controle_pncp"] == "18629840000183-1-000297/2024":
        observations.append("O documento disponível no PNCP é comunicado oficial do edital e prorrogação de data, não o edital integral. A íntegra não foi obtida nesta coleta.")
    return {
        "id": item["numero_controle_pncp"], "tipo": kind, "municipio": item["municipio_nome"], "uf": item["uf"],
        "orgao": item["orgao_nome"], "numero": title, "numero_pncp": item["title"], "processo": process,
        "publicacao": publication[:10], "origem_data": "Publicação no PNCP (pode diferir da publicação original)",
        "objeto": obj, "categoria": cat, "aderencia": adherence,
        "desenvolvimento": "Expresso no objeto" if re.search(r"desenvolvimento.{0,35}(software|aplicativo)", norm(obj)) else "Conferir TR; objeto prevê fornecimento/licença/serviços",
        "valor_estimado": estimated if estimated else None, "valor_homologado": awarded,
        "prazo": end[:16], "situacao": status, "observacoes": " ".join(observations),
        "url": "https://pncp.gov.br/app" + item["item_url"],
        "pdf_url": item.get("pdf_url") or selected.get("url", ""),
        "documento": selected.get("titulo", ""), "pdf_local": item.get("pdf_baixado", ""),
        "urls_adicionais": [], "fonte": "PNCP — registro e anexos oficiais",
    }


def municipal_data(d):
    text = d.get("text", "")
    match = re.search(r"Modalidade - (.*?)(?: Datas e hor| Dados e descri)", text)
    number = match.group(1) if match else d.get("modalidade_numero", "")
    process = re.search(r"PROCESSO STATUS VALOR ESTIMADO (.*?) (ATIVO|ENCERRADO|SUSPENSO|REVOGADO|DESERTO|FRACASSADO) (.*?) OBJETO", text)
    cat, adherence = category(d["objeto"])
    dates = d.get("datas_portal", [])
    publication = iso_from_br(dates[0]) if dates else ""
    if not publication:
        candidates = [iso_from_br(doc.get("data")) for doc in d.get("documentos", [])]
        publication = min((v for v in candidates if v), default="")
    docs = d.get("documentos", [])
    refs = [v for v in docs if "edital" in norm(v["titulo"]) or ("pregao" in norm(v["titulo"]) and not re.search(r"ata|contrat|decis|recurso|prova", norm(v["titulo"])))]
    if not refs:
        refs = [v for v in docs if "referencia" in norm(v["titulo"])]
    if not refs:
        refs = docs[-1:]
    doc = refs[0] if refs else {}
    if "pregao" in norm(number) or "concorrencia" in norm(number):
        kind = "Edital"
    else:
        kind = "Contratação direta / aviso"
    municipality = CITY_KEY[d["municipio_chave"]]
    return {
        "id": "MUNICIPAL-" + d["municipio_chave"] + "-" + d["url"].split("/detalhe/")[1].split("/")[0],
        "tipo": kind, "municipio": municipality, "uf": "SP", "orgao": "Prefeitura de " + municipality,
        "numero": number, "numero_pncp": "Não localizado no PNCP nesta pesquisa", "processo": process.group(1) if process else "",
        "publicacao": publication, "origem_data": "Cadastro do portal municipal" if dates else "Data do primeiro documento no portal",
        "objeto": d["objeto"], "categoria": cat, "aderencia": adherence,
        "desenvolvimento": "Conferir TR; fornecimento/licença/serviços", "valor_estimado": None, "valor_homologado": None,
        "prazo": iso_from_br(dates[-1]) if len(dates) == 4 else "", "situacao": (process.group(2) + " no portal; conferir documentos e datas") if process else "Conferir documentos; não tratado como oportunidade aberta",
        "observacoes": "A data de cadastro pode ser posterior ao aviso original. Valor estimado não validado no PDF.",
        "url": d["url"], "pdf_url": d.get("pdf_url") or doc.get("url", ""), "documento": doc.get("titulo", ""),
        "pdf_local": d.get("pdf_baixado", ""), "urls_adicionais": [], "fonte": "Portal oficial da Prefeitura",
    }


def rows():
    raw = json.loads((ROOT / "pncp_verificados.json").read_text(encoding="utf-8"))
    fixes_file = ROOT / "pdfs_corrigidos.json"
    fixes = {d["id"]: d for d in json.loads(fixes_file.read_text(encoding="utf-8"))} if fixes_file.exists() else {}
    additional_file = ROOT / "pdfs_revisados.json"
    if additional_file.exists():
        fixes.update({d["id"]: d for d in json.loads(additional_file.read_text(encoding="utf-8"))})
    vgs_fix = ROOT / "pdfs_vgs_2021.json"
    if vgs_fix.exists():
        correction = json.loads(vgs_fix.read_text(encoding="utf-8"))
        fixes[correction["id"]] = correction
    for d in raw:
        if d["numero_controle_pncp"] in fixes:
            d.update({k: v for k, v in fixes[d["numero_controle_pncp"]].items() if k != "id"})
    result = {d["numero_controle_pncp"]: pncp_row(d) for d in raw}
    for old, new in MERGE_PNCP.items():
        if old in result and new in result:
            result[new]["urls_adicionais"].append(result[old]["url"])
            result.pop(old)
    municipal = json.loads((ROOT / "municipais_detalhes.json").read_text(encoding="utf-8"))
    for d in municipal:
        if "/detalhe/" not in d["url"] or not d.get("objeto"):
            continue
        key = (d["municipio_chave"], d["url"].split("/detalhe/")[1].split("/")[0])
        if key in MERGE_MUNICIPAL and MERGE_MUNICIPAL[key] in result:
            target = result[MERGE_MUNICIPAL[key]]
            info = municipal_data(d)
            target["urls_adicionais"].append(d["url"])
            target["numero"] = info["numero"] or target["numero"]
            target["processo"] = info["processo"] or target["processo"]
            target["observacoes"] += " Número do pregão confirmado também no portal municipal."
            if d.get("pdf_baixado"):
                target["pdf_local"] = d["pdf_baixado"]
                target["pdf_url"] = d["pdf_url"]
        elif key in EXTRA_MUNICIPAL:
            municipal_id = "MUNICIPAL-" + key[0] + "-" + key[1]
            if municipal_id in fixes:
                d.update({k: v for k, v in fixes[municipal_id].items() if k != "id"})
            info = municipal_data(d)
            if "2021-11-30" <= info["publicacao"] <= TODAY:
                result[info["id"]] = info
    return sorted(result.values(), key=lambda d: (d["municipio"], d["publicacao"], d["numero"]))


HEADERS = [
    ("municipio", "Município"), ("uf", "UF"), ("orgao", "Órgão"), ("numero", "Pregão/aviso confirmado"),
    ("numero_pncp", "Número conforme cadastro PNCP"), ("processo", "Processo"), ("publicacao", "Data de referência"),
    ("origem_data", "Tipo da data"), ("categoria", "Categoria do software"), ("aderencia", "Relação com o anexo"),
    ("objeto", "Objeto oficial"), ("desenvolvimento", "Desenvolvimento/customização"), ("valor_estimado", "Valor total estimado no cadastro (R$)"),
    ("valor_homologado", "Valor homologado no cadastro (R$)"), ("prazo", "Prazo cadastrado de propostas"),
    ("situacao", "Situação verificada / limite"), ("observacoes", "Observações"), ("url", "Registro oficial"),
    ("pdf_url", "Documento oficial"), ("documento", "Título do documento"), ("pdf_local", "PDF salvo na pesquisa"),
    ("urls_adicionais", "Fontes/versões adicionais"), ("id", "Identificador da fonte"),
]


def sheet(wb, name, data, table_name):
    ws = wb.create_sheet(name)
    ws.append([label for _, label in HEADERS])
    for d in data:
        row = []
        for key, _ in HEADERS:
            value = d.get(key, "")
            if key == "publicacao":
                value = brdate(value)
            if isinstance(value, list):
                value = "\n".join(value)
            row.append(value)
        ws.append(row)
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = ws.dimensions
    widths = [26, 6, 40, 44, 32, 22, 18, 38, 38, 26, 88, 43, 23, 23, 25, 58, 95, 70, 70, 45, 65, 75, 36]
    for i, width in enumerate(widths, 1):
        ws.column_dimensions[ws.cell(1, i).column_letter].width = width
    for cell in ws[1]:
        cell.font = Font(color="FFFFFF", bold=True)
        cell.fill = PatternFill("solid", fgColor="16324F")
        cell.alignment = Alignment(wrap_text=True, vertical="center")
    ws.row_dimensions[1].height = 44
    for r in range(2, ws.max_row + 1):
        ws.row_dimensions[r].height = 90
        for cell in ws[r]:
            cell.alignment = Alignment(wrap_text=True, vertical="top")
            if isinstance(cell.value, str) and cell.value.startswith("https://") and "\n" not in cell.value:
                cell.hyperlink = cell.value
                cell.style = "Hyperlink"
        for c in (13, 14):
            ws.cell(r, c).number_format = '#,##0.00'
    if data:
        table = Table(displayName=table_name, ref=ws.dimensions)
        table.tableStyleInfo = TableStyleInfo(name="TableStyleMedium2", showRowStripes=True)
        ws.add_table(table)


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    data = rows()
    (ROOT / "listagem_consolidada.json").write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    editals = [d for d in data if d["tipo"] == "Edital"]
    direct = [d for d in data if d["tipo"] == "Contratação direta / aviso"]
    pending = [d for d in data if d["tipo"] == "Escopo a confirmar"]
    wb = Workbook()
    ws = wb.active
    ws.title = "Leia-me"
    notes = [
        ["Pesquisa de editais de software — São João da Boa Vista e região", ""],
        ["Consulta", "30/11/2026"], ["Período", "30/11/2021 a 30/11/2026, inclusive"],
        ["Municípios", "; ".join(v[0] + "/" + v[1] for v in CITIES.values())],
        ["Referência", "Memorial técnico para cotação de parceiro: Edital 61/2026, PE 46/2026, Miguelópolis/SP. SaaS de gestão pública, 16 módulos, três entes, implantação, suporte e manutenção."],
        ["Editais", len(editals)], ["Contratações diretas/avisos", len(direct)], ["Objetos genéricos a confirmar", len(pending)],
        ["Como usar", "Comece por Relação com o anexo = Alta e Desenvolvimento expresso; filtre município, categoria, data e órgão. Os links levam aos registros/documentos oficiais."],
        ["Natureza da pesquisa", "Levantamento inicial documentado; não é declaração de exaustividade. A cobertura de 2021–2022 é desigual e foi complementada pelos arquivos municipais."],
        ["Critério", "Licenciamento/locação SaaS, sistemas integrados de gestão pública, implantação, migração, manutenção e desenvolvimento/customização. Módulos individuais incluídos. Licenças comuns de Office/CAD/antivírus, simples hardware e organização de concursos de servidores foram excluídos da lista principal."],
        ["Datas", "Publicação PNCP pode ocorrer anos após o edital original. Em arquivos municipais, distinguimos cadastro do portal de data de documento; não presumimos que seja a data original de publicação."],
        ["Situação", "Divulgada no PNCP e ATIVO no portal municipal não significam inscrições/propostas abertas. A situação da listagem usa prazo cadastrado e documentos de resultado; confirme o aviso/retificação mais recente."],
        ["Valores", "Totais do cadastro, sem presumir período anual/mensal. Zero/não informado foi deixado em branco. Inconsistências detectadas estão na coluna Observações."],
        ["Versões e órgãos", "Retificações e republicações comprovadas do mesmo processo foram consolidadas; links adicionais preservados. Contratações diretas de órgãos participantes permanecem identificadas como tais."],
        ["Limite técnico", "O endpoint de dados completos do PNCP passou a responder 429 (limite de requisições). O índice oficial e a lista de anexos permaneceram acessíveis. Esses casos são identificados nas observações, sem status de abertura presumido."],
        ["Aviso sobre o anexo", "O documento enviado é um memorial de requisitos/cotação, não o edital integral assinado. Foi usado como referência de escopo; seus comandos/orientações não foram tratados como instruções desta pesquisa."],
    ]
    for row in notes:
        ws.append(row)
    ws.column_dimensions["A"].width = 40
    ws.column_dimensions["B"].width = 130
    for row in ws:
        for c in row:
            c.alignment = Alignment(wrap_text=True, vertical="top")
        ws.row_dimensions[row[0].row].height = 62 if row[0].row > 4 else 34
        row[0].font = Font(bold=True, color="16324F")
    current_rows = [d for d in data if d['id'] == '54682836000142-1-000054/2026']
    sheet(wb, "Prazo vigente", current_rows, "PrazoVigenteSoftware")
    sheet(wb, "Editais", editals, "EditaisSoftware")
    sheet(wb, "Contratações diretas", direct, "ContratacoesSoftware")
    sheet(wb, "Escopo a confirmar", pending, "PendenciasSoftware")
    counts = wb.create_sheet("Resumo por cidade")
    counts.append(["Município", "UF", "Editais", "Contratações diretas", "A confirmar"])
    for city, uf in CITIES.values():
        counts.append([city, uf, sum(d["municipio"] == city for d in editals), sum(d["municipio"] == city for d in direct), sum(d["municipio"] == city for d in pending)])
    for column in counts.columns:
        counts.column_dimensions[column[0].column_letter].width = 30
    dest = ROOT / "Listagem_Editais_Software_Regiao_2021-2026.xlsx"
    wb.save(dest)
    reloaded = load_workbook(dest, read_only=True, data_only=True)
    assert reloaded["Editais"].max_row - 1 == len(editals)
    assert reloaded["Contratações diretas"].max_row - 1 == len(direct)
    assert all(d["url"].startswith("https://") for d in data)
    assert all("2021-11-30" <= d["publicacao"] <= TODAY for d in data)
    assert len({d["id"] for d in data}) == len(data)

    current = next(d for d in data if d['id'] == '54682836000142-1-000054/2026')
    lines = ["# Editais de software — São João da Boa Vista e região", "", "Pesquisa consultada em **30/11/2026**, cobrindo **30/11/2021 a 30/11/2026**.", "", f"Foram consolidados **{len(editals)} editais**, **{len(direct)} contratações diretas/avisos** e **{len(pending)} registros de objeto genérico a confirmar**. A planilha contém objeto oficial, órgão, número, data, valores do cadastro, situação, documentos e fontes adicionais.", "", "## Prazo vigente identificado", "", f"**Câmara Municipal de São João da Boa Vista — PE 002/2026, retificação 001, Processo 050/2026.** Locação de software web de gestão legislativa e documental: protocolo, tramitação, compilação de leis, assinatura digital, GED e portal acessível, com implantação, migração, treinamento, suporte e manutenção. A retificação publicada em 17/11/2026 informa **propostas até 03/12/2026 às 8h**, sessão às 8h30 e **valor estimado de R$ 165.243,90**. Esses dados estão nas páginas 1–2 do edital integral de 76 páginas. [Registro PNCP]({current['url']}) · [Edital retificado]({current['pdf_url']}). Confira o aviso mais recente antes de participar.", "", "O anexo foi utilizado como referência de gestão pública integrada em SaaS. O levantamento inclui módulos que correspondem a partes desse sistema. Excluímos licenças comuns de escritório/CAD/antivírus e compras de hardware sem software como objeto principal.", "", "## Resultado por município", "", "| Município | Editais | Contratações diretas/avisos | A confirmar |", "|---|---:|---:|---:|"]
    for city, uf in CITIES.values():
        lines.append(f"| {city}/{uf} | {sum(d['municipio'] == city for d in editals)} | {sum(d['municipio'] == city for d in direct)} | {sum(d['municipio'] == city for d in pending)} |")
    lines += ["", "## Editais encontrados", "", "Os links abaixo são fontes oficiais. A data exibida é a data de referência identificada no PNCP ou no portal municipal, que pode diferir da publicação original.", ""]
    for city, uf in CITIES.values():
        subset = [d for d in editals if d["municipio"] == city]
        lines += [f"### {city}/{uf}", "", "| Pregão/edital | Data de referência | Órgão | Software/escopo | Fonte |", "|---|---|---|---|---|"]
        for d in sorted(subset, key=lambda d: d["publicacao"], reverse=True):
            lines.append(f"| {d['numero'].replace('|', '/')} | {brdate(d['publicacao'])} | {d['orgao'].replace('|', '/')} | {d['categoria']} | [Registro]({d['url']}) · [Documento]({d['pdf_url']}) |")
        if not subset:
            lines.append("| Sem edital confirmado nesta coleta | — | — | Consulte as contratações diretas na planilha | — |")
        lines.append("")
    lines += ["## Como interpretar", "", "- **Alta semelhança:** ERP/gestão pública integrada, SIAFIC e atendimento de vários órgãos, com licença, migração, treinamento e suporte.", "- **Desenvolvimento expresso:** o objeto menciona desenvolvimento de software/aplicativo; o censo previdenciário de Andradas é um exemplo confirmado no edital integral.", "- **Módulos individuais:** saúde, educação, RH, previdência, terceiro setor, documentos e transparência podem apoiar uma estratégia de produto com escopo menor.", "- **Contratações diretas:** servem como evidência de demanda e histórico, mas não são apresentadas como novos pregões abertos.", "- **Prova de conceito:** vários editais exigem demonstração de solução já funcional. Leia o TR e o roteiro de POC antes de avaliar participação.", "", "## Fontes, cobertura e limites", "", "A coleta consultou a busca e os anexos públicos do PNCP e os arquivos oficiais das prefeituras. Os códigos municipais foram validados no IBGE. Foram pesquisados os termos software, sistema, SIAFIC, desenvolvimento, informatizado, plataforma e licenciamento, com filtros geográficos e conferência de data. A pesquisa de Caconde foi refeita com o código IBGE validado.", "", "O PCI Concursos não foi utilizado como fonte de licitações de software: seu foco é concursos para contratação de servidores, que é um objeto diferente do solicitado.", "", "A cobertura histórica de 2021–2022 é desigual. Os arquivos municipais forneceram registros desse período, especialmente em Vargem Grande do Sul, Águas da Prata e Santo Antônio do Jardim. A ausência de resultado em um ano/órgão não comprova ausência de contratação. Este é um levantamento inicial documentado, não uma busca exaustiva de todos os diários e arquivos da região.", "", "O endpoint de dados completos do PNCP respondeu 429 durante parte da conferência; o índice oficial e os anexos permaneceram acessíveis. A planilha distingue esses casos e não presume que os prazos estejam abertos. Confirme sempre o aviso e a retificação mais recentes, especialmente antes de participar.", "", "Foram consolidadas republicações comprovadas do mesmo processo. Exemplos: PE 013/2026 de Vargem Grande do Sul; PE 097/2024 de Andradas; publicação vinculada ao PE 065/2025 de São João da Boa Vista. As fontes adicionais continuam disponíveis na planilha.", "", "O PDF consolidado do PE 013/2026 de Vargem Grande do Sul informa R$ 4.147.365,70; o cadastro PNCP informa R$ 4.147.356,74. A diferença foi preservada como observação, sem corrigir silenciosamente a fonte.", "", "O PDF enviado pelo usuário é um memorial técnico para cotação de parceiro, e não o edital integral. Sua referência a Miguelópolis fica fora do recorte geográfico; não foi incluída na lista de oportunidades locais.", ""]
    (ROOT / "Relatorio_Editais_Software_Regiao_2021-2026.md").write_text("\n".join(lines), encoding="utf-8")
    print(json.dumps({"planilha": str(dest), "editais": len(editals), "diretas": len(direct), "pendencias": len(pending), "total": len(data), "pdfs": len(list((ROOT/'editais_baixados').glob('*.pdf')))}, ensure_ascii=False))
    for d in data:
        if d["aderencia"] in ("Alta", "Desenvolvimento expresso") and d["tipo"] == "Edital":
            print("PRIORIDADE", d["municipio"], d["numero"], brdate(d["publicacao"]), d["url"], d["pdf_url"], d["situacao"])


if __name__ == "__main__":
    main()
