// Monta public/ para a Vercel: páginas, assets, PDFs da pesquisa e o envio direto ao Vercel Blob empacotado.
import fs from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';
import { ROOT } from '../backend/config.mjs';

const output = path.join(ROOT, 'public');
await fs.rm(output, { recursive: true, force: true });
await fs.mkdir(output, { recursive: true });
for (const file of ['index.html', 'login.html']) await fs.copyFile(path.join(ROOT, file), path.join(output, file));
await fs.cp(path.join(ROOT, 'assets'), path.join(output, 'assets'), { recursive: true, filter: source => path.basename(source) !== 'dados.js' });
await fs.cp(path.join(ROOT, 'editais_baixados'), path.join(output, 'editais_baixados'), { recursive: true });
await build({ entryPoints: [path.join(ROOT, 'client', 'blob-upload.mjs')], bundle: true, format: 'iife', platform: 'browser', target: 'es2020', minify: true, outfile: path.join(output, 'assets', 'blob-upload.js'), logLevel: 'warning' });
console.log('public/ pronto para a Vercel.');
