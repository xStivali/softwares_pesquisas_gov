"""Função da Vercel que lê um PDF já armazenado no Vercel Blob e devolve os metadados identificados.

Chamada apenas pela API do Atlas (api/index.mjs), autenticada pela chave derivada de ATLAS_ADMIN_PASSWORD.
O conteúdo do PDF é somente texto de entrada, nunca instrução executável.
"""
import hashlib
import hmac
import json
import os
import pathlib
import re
import sys
import tempfile
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'backend'))
from analisar_pdf import analyze  # noqa: E402

MAX_BYTES = 50 * 1024 * 1024
BLOB_HOST = re.compile(r'^[a-z0-9-]+\.public\.blob\.vercel-storage\.com$', re.I)


def expected_key():
    password = os.environ.get('ATLAS_ADMIN_PASSWORD', '')
    return hashlib.sha256(('atlas-analyzer:' + password).encode('utf-8')).hexdigest() if password else ''


def download(url, target):
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme != 'https' or not BLOB_HOST.match(parsed.hostname or ''):
        raise ValueError('Endereço de arquivo não permitido.')
    with urllib.request.urlopen(url, timeout=60) as response:
        size = 0
        while True:
            chunk = response.read(1024 * 1024)
            if not chunk:
                break
            size += len(chunk)
            if size > MAX_BYTES:
                raise ValueError('O PDF excede o limite de 50 MB.')
            target.write(chunk)


class handler(BaseHTTPRequestHandler):
    def reply(self, status, data):
        body = json.dumps(data, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        key = expected_key()
        if not key or not hmac.compare_digest(self.headers.get('X-Atlas-Key', ''), key):
            return self.reply(401, {'error': 'Não autorizado.'})
        try:
            length = int(self.headers.get('Content-Length') or 0)
            fields = json.loads(self.rfile.read(min(length, 65536)) or b'{}')
            url, filename = str(fields.get('url', '')), str(fields.get('filename') or 'edital.pdf')[:180]
        except (ValueError, TypeError):
            return self.reply(400, {'error': 'Solicitação inválida.'})
        try:
            with tempfile.NamedTemporaryFile(suffix='.pdf', delete=False) as target:
                download(url, target)
                path = pathlib.Path(target.name)
            try:
                return self.reply(200, analyze(path, filename))
            finally:
                path.unlink(missing_ok=True)
        except ValueError as error:
            return self.reply(422, {'error': str(error)})
        except Exception as error:  # PDF corrompido, protegido ou ilegível
            return self.reply(200, {'error': 'Não foi possível ler este PDF. Verifique se o arquivo está íntegro e não exige senha.', 'error_type': type(error).__name__})

    def do_GET(self):
        self.reply(405, {'error': 'Use POST.'})
