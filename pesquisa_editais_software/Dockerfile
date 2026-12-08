FROM node:24-bookworm-slim

ENV NODE_ENV=production \
    PYTHONDONTWRITEBYTECODE=1 \
    ATLAS_HOST=0.0.0.0 \
    ATLAS_PORT=8877 \
    ATLAS_DATA_DIR=/app/data \
    ATLAS_PYTHON=/opt/atlas-python/bin/python

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-venv poppler-utils tesseract-ocr tesseract-ocr-por tesseract-ocr-eng \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/atlas-python
COPY requirements.txt /tmp/atlas-requirements.txt
RUN /opt/atlas-python/bin/pip install --no-cache-dir -r /tmp/atlas-requirements.txt

WORKDIR /app
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --chown=node:node server.mjs index.html login.html ./
COPY --chown=node:node backend ./backend
COPY --chown=node:node assets ./assets
COPY --chown=node:node src/listagem_consolidada.json src/municipios-br.json src/seed-documents.json src/Listagem_Editais_Software_Regiao_2021-2026.xlsx src/Relatorio_Editais_Software_Regiao_2021-2026.md ./src/
COPY --chown=node:node editais_baixados ./editais_baixados
RUN mkdir -p /app/data && chown node:node /app/data

USER node
EXPOSE 8877
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8877/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.mjs"]
