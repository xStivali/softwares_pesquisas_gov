import fs from 'node:fs/promises';
import path from 'node:path';
import { root } from './server.mjs';

const input = path.join(root,'src','listagem_consolidada.json');
const rows = JSON.parse(await fs.readFile(input,'utf8'));
if (!Array.isArray(rows) || rows.some(row => !row.id || !row.municipio || !row.categoria)) throw new Error('A listagem deve conter registros com id, município e categoria.');
await fs.writeFile(path.join(root,'assets','dados.js'),'window.ATLAS_EDITAIS = '+JSON.stringify(rows,null,2)+';\n','utf8');
console.log(`${rows.length} registros carregados na página.`);
