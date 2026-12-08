"""Identificação local. Conteúdo do PDF é somente texto de entrada, nunca instrução executável."""
import argparse
import json
import logging
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import unicodedata

from pypdf import PdfReader

logging.getLogger('pypdf').setLevel(logging.ERROR)
ROOT = pathlib.Path(__file__).resolve().parent.parent
UF_NAMES = {'sao paulo':'SP','minas gerais':'MG','rio de janeiro':'RJ','espirito santo':'ES','parana':'PR','santa catarina':'SC','rio grande do sul':'RS','bahia':'BA','pernambuco':'PE','ceara':'CE','goias':'GO','distrito federal':'DF','para':'PA','amazonas':'AM','mato grosso':'MT','mato grosso do sul':'MS','maranhao':'MA','piaui':'PI','rio grande do norte':'RN','paraiba':'PB','alagoas':'AL','sergipe':'SE','tocantins':'TO','rondonia':'RO','roraima':'RR','acre':'AC','amapa':'AP'}


def norm(value):
    return re.sub(r'\s+', ' ', ''.join(c for c in unicodedata.normalize('NFKD',value or '') if not unicodedata.combining(c))).lower().strip()


def object_text(text):
    candidates = [
        r'(?:OBJETO\s*[:\-]|DO OBJETO\s*[:.\-]?)\s*(.{60,6500}?)(?=\s+(?:DATA (?:DO|DA)|VALOR ESTIMADO|PREÂMBULO|PREAMBULO|CRITÉRIO DE JULGAMENTO|CRITERIO DE JULGAMENTO|2\s*[-–.]\s|INTEGRAM ESTE EDITAL|RESUMO|DA PARTICIPAÇÃO)|$)',
        r'(?:1\.1\.?|1\s*[.-]\s*OBJETO)\s*(.{80,5000}?)(?=\s+(?:1\.2|2\.|2\s*-|DATA)|$)',
    ]
    for pattern in candidates:
        match = re.search(pattern,text[:60000],re.I|re.S)
        if match:
            return re.sub(r'\s+',' ',match.group(1)).strip()[:5000]
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    for index,line in enumerate(lines[:100]):
        if re.search(r'objeto|modelo de fornecimento|escopo geral',norm(line)):
            return ' '.join(lines[index:index+15])[:2500]
    return re.sub(r'\s+',' ',text[:1600]).strip()


def identify_city(text,filename,cities):
    normalized = norm(text)
    intro = normalized[:18000]
    front = normalized[:6000]
    file_hint = norm(filename.replace('_',' ').replace('-',' '))
    grouped = {}
    for city in cities:
        grouped.setdefault(norm(city['nome']),[]).append(city)
    candidates=[]
    for name,matches in grouped.items():
        pattern = r'(?<![a-z])'+re.escape(name)+r'(?![a-z])'
        positions=list(re.finditer(pattern,intro))
        if not positions:
            continue
        prefix_hits=len(re.findall(r'(?:prefeitura(?: municipal)?|municipio|camara(?: municipal)?|cidade|comarca|estancia(?: \w+){0,3})\s+(?:de|do|da)?\s*'+re.escape(name),intro))
        front_count=len(re.findall(pattern,front))
        total_count=min(20,len(re.findall(pattern,normalized)))
        for city in matches:
            uf=city['uf'].lower()
            suffix=len(re.findall(pattern+r'\s*[/,–-]?\s*(?:estado\s+(?:de|do)\s+)?'+re.escape(uf)+r'\b',intro))
            state_name=next((name for name,code in UF_NAMES.items() if code==city['uf']),None)
            named_state=bool(state_name and re.search(r'estado (?:de|do) '+re.escape(state_name),front))
            unique=len(matches)==1
            raw=front_count*3+prefix_hits*7+suffix*9+total_count*.3+(2 if name in file_hint else 0)+(4 if named_state else 0)
            if not unique and not suffix and not named_state:
                raw*=.40
            confidence=min(.99,.37+min(front_count,5)*.055+min(prefix_hits,3)*.10+min(suffix,2)*.12+(0.07 if unique else 0)+(0.06 if named_state else 0))
            if not unique and not suffix and not named_state:
                confidence=min(confidence,.58)
            position=positions[0].start()
            evidence=intro[max(0,position-65):position+len(name)+65]
            candidates.append({**city,'score':round(raw,2),'confidence':round(confidence,2),'evidence':evidence})
    candidates.sort(key=lambda c:c['score'],reverse=True)
    if not candidates:
        return None,[],False
    top=candidates[0]
    ambiguous=len(candidates)>1 and candidates[1]['score']>=top['score']*.78
    if ambiguous:
        top['confidence']=min(top['confidence'],.65)
    return top,candidates[:5],ambiguous


def identify_categories(text,focus,taxonomy):
    normalized=norm(text)
    primary_text=norm(focus)
    introductory=norm(text[:10000])
    scores=[]
    for rule in taxonomy:
        primary=[p for p in rule['strong'] if re.search(p,primary_text)]
        intro=[p for p in rule['strong'] if re.search(p,introductory)]
        body=[p for p in rule['patterns'] if re.search(p,normalized)]
        score=len(primary)*12+len(intro)*2+len(body)
        if not score:
            continue
        confidence=.96 if primary else .86 if len(intro)>=2 else .70 if intro else .45
        scores.append({'name':rule['name'],'score':score,'confidence':confidence,'in_object':bool(primary),'matches':primary or intro or body})
    scores.sort(key=lambda r:r['score'],reverse=True)
    # Uma solução integrada pode ter muitos módulos; o objeto define o tipo principal.
    integrated=next((s for s in scores if s['name']=='Gestão pública integrada / ERP / SIAFIC' and s['in_object']),None)
    if integrated:
        scores.remove(integrated);scores.insert(0,integrated)
    if not scores:
        return 'Software — escopo a detalhar',[],0.0
    primary=scores[0]
    accepted=[s for s in scores if s['in_object'] or s['confidence']>=.70 or len(s['matches'])>=2]
    if primary not in accepted:
        accepted.insert(0,primary)
    return primary['name'],accepted,primary['confidence']


def date_after_label(text,patterns):
    compact=re.sub(r'\s+',' ',text)
    for pattern in patterns:
        match=re.search(pattern+r'.{0,150}?(\d{2})\s*/\s*(\d{2})\s*/\s*(\d{4})(?:\s*(?:às|as|,)?\s*(\d{1,2})[:h](\d{2})?)?',compact,re.I)
        if match:
            day,month,year,hour,minute=match.groups()
            try:
                import datetime
                datetime.date(int(year),int(month),int(day))
            except ValueError:
                continue
            value=f'{year}-{month}-{day}'
            if hour is not None and 0<=int(hour)<=23 and (minute is None or int(minute)<=59):
                value+=f'T{int(hour):02d}:{int(minute or 0):02d}'
            return value
    return None


def read_pdf(pdf_path):
    reader=PdfReader(pdf_path)
    if reader.is_encrypted and not reader.decrypt(''):
        return '',len(reader.pages),[],['O PDF está protegido por senha. Preencha os dados para revisão ou envie uma cópia com texto acessível.'],False
    total=len(reader.pages)
    pages=[];needs_ocr=[]
    for index,page in enumerate(reader.pages[:500]):
        try:
            text=page.extract_text() or ''
        except Exception:
            text=''
        pages.append(text)
        if len(re.sub(r'\s','',text))<100:
            needs_ocr.append(index)
    warnings=[];ocr_used=[]
    converter=shutil.which('pdftoppm');tesseract=shutil.which('tesseract')
    if needs_ocr and converter and tesseract:
        with tempfile.TemporaryDirectory(prefix='atlas-ocr-') as directory:
            for index in needs_ocr[:12]:
                image=pathlib.Path(directory)/f'page-{index}'
                try:
                    subprocess.run([converter,'-f',str(index+1),'-l',str(index+1),'-singlefile','-scale-to','2000','-png',str(pdf_path),str(image)],capture_output=True,timeout=30,check=True)
                    result=subprocess.run([tesseract,str(image)+'.png','stdout','-l','por+eng','--psm','6'],capture_output=True,timeout=35,check=True)
                    pages[index]=result.stdout.decode('utf-8','replace')
                    ocr_used.append(index+1)
                except (subprocess.SubprocessError,OSError):
                    warnings.append(f'Não foi possível ler automaticamente a página {index+1}.')
    if needs_ocr and not ocr_used and len(''.join(pages).strip())<300:
        warnings.append('Pouco texto legível no PDF. Revise a cidade e os tipos de software antes de incluir no mapa.')
    if total>500:
        warnings.append('O documento possui mais de 500 páginas; a identificação usou as primeiras 500. Revise os dados.')
    text='\n'.join(pages)
    return text,total,ocr_used,warnings,total<=500


def analyze(pdf_path,filename):
    text,total,ocr_pages,warnings,complete=read_pdf(pdf_path)
    cities=json.loads((ROOT/'src'/'municipios-br.json').read_text(encoding='utf-8'))
    taxonomy=json.loads((ROOT/'backend'/'taxonomy.json').read_text(encoding='utf-8'))
    focus=object_text(text)
    city,candidates,ambiguous=identify_city(text,filename,cities)
    category,types,category_confidence=identify_categories(text,focus,taxonomy)
    compact=re.sub(r'\s+',' ',text[:15000])
    number=re.search(r'(?:EDITAL\s+(?:DE\s+)?)?PREG[AÃ]O\s*(?:\(\s*ELETR[ÔO]NICO\s*\)|ELETR[ÔO]NICO)?\s*(?:N\s*[º°o.]*\s*)?([0-9]{1,6}\s*/\s*[0-9]{2,4}(?:\s*-\s*[A-Z])?)',compact,re.I)
    if number:
        title='Pregão Eletrônico '+re.sub(r'\s+','',number.group(1))
    else:
        number=re.search(r'EDITAL\s*(?:N\s*[º°o.]*\s*)?([0-9]{1,6}\s*/\s*[0-9]{2,4})',compact,re.I)
        title='Edital '+re.sub(r'\s+','',number.group(1)) if number else pathlib.Path(filename).stem.replace('_',' ')[:180]
    process=re.search(r'PROCESSO\s*(?:ADMINISTRATIVO|LICITAT[ÓO]RIO)?\s*(?:N\s*[º°o.]*\s*)?[:.\-]?\s*([0-9.\-]{1,25}\s*/\s*[0-9]{2,4}(?:\s*-\s*[A-Z])?)',compact,re.I)
    org=next((re.sub(r'\s+',' ',line).strip() for line in text.splitlines()[:35] if re.search(r'prefeitura|c[aâ]mara municipal|instituto de previd',line,re.I) and 8<len(line)<220),None)
    if not org and city:
        org='Município de '+city['nome']
    kind='Contratação direta / aviso' if re.search(r'(?:dispensa de licita[cç][aã]o|aviso de contrata[cç][aã]o direta|inexigibilidade)',compact[:1800],re.I) and not number else 'Edital'
    memo=bool(re.search(r'memorial t[eé]cnico para cota[cç][aã]o|especifica[cç][aã]o t[eé]cnica de requisitos',compact[:1500],re.I))
    publication=date_after_label(text[:10000],[r'data (?:de|da) publica[cç][aã]o',r'publicado em'])
    deadline=date_after_label(text[:15000],[r'(?:t[eé]rmino|fim).{0,40}(?:prazo|recebimento|envio)',r'(?:limite|at[eé]).{0,35}recebimento.{0,25}propostas',r'recebimento das propostas.{0,10}at[eé]'])
    city_confidence=city['confidence'] if city else 0.0
    readable=len(re.sub(r'\s','',text))>=250
    recognized_edital=bool(number or re.search(r'EDITAL.{0,50}(?:PREG[AÃ]O|LICITA[CÇ][AÃ]O)',compact[:3000],re.I))
    needs_review=not (city_confidence>=.82 and category_confidence>=.85 and readable and recognized_edital and complete and not ambiguous)
    if not city:
        warnings.append('Cidade não identificada com segurança.')
    if ambiguous:
        warnings.append('Há mais de uma cidade com destaque no documento; confirme o município contratante.')
    if category_confidence<.85:
        warnings.append('Confirme o tipo principal de software e os módulos necessários.')
    if memo:
        warnings.append('O documento parece ser um memorial técnico ou especificação de requisitos; confirme sua identificação.')
        needs_review=True
    return {
        'municipio':city['nome'] if city else '', 'uf':city['uf'] if city else '', 'codigo_ibge':city['codigo_ibge'] if city else None,
        'categoria':category,'categorias':[t['name'] for t in types] or [category],
        'numero':title,'processo':re.sub(r'\s+','',process.group(1)) if process else '',
        'orgao':org or '', 'objeto':focus,'tipo':kind,'publicacao':publication[:10] if publication else None,'prazo':deadline,
        'confidence':{'city':round(city_confidence,2),'category':round(category_confidence,2)},
        'city_candidates':candidates,'category_candidates':types,'needs_review':needs_review,'warnings':list(dict.fromkeys(warnings)),
        'page_count':total,'ocr_pages':ocr_pages,'extraction':'ocr' if ocr_pages else 'text',
        'excerpt':text[:6500], 'document_kind':'Memorial técnico / especificação' if memo else 'Documento de contratação',
        'desenvolvimento':'Expresso no objeto' if re.search(r'desenvolvimento.{0,40}(?:software|aplicativo)',norm(focus)) else 'Conferir requisitos do documento'
    }


if __name__=='__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    parser=argparse.ArgumentParser();parser.add_argument('pdf');parser.add_argument('--filename',default='edital.pdf');args=parser.parse_args()
    try:
        result=analyze(pathlib.Path(args.pdf),args.filename)
        print(json.dumps(result,ensure_ascii=False))
    except Exception as error:
        print(json.dumps({'error':'Não foi possível ler este PDF. Verifique se o arquivo está íntegro e não exige senha.','error_type':type(error).__name__},ensure_ascii=False))
        sys.exit(1)
