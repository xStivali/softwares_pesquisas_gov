// Empacotado por scripts/build.mjs em assets/blob-upload.js: envia o PDF direto do navegador ao Vercel Blob,
// sem passar pelo limite de 4,5 MB das funções da Vercel.
import { upload } from '@vercel/blob/client';

window.AtlasBlobUpload = async (file, csrf) => {
  const name = file.name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9._-]+/g, '-').slice(-120) || 'edital.pdf';
  const blob = await upload(`editais/${name}`, file, {
    access: 'public',
    contentType: 'application/pdf',
    handleUploadUrl: '/api/uploads/blob-token',
    headers: { 'X-CSRF-Token': csrf },
    multipart: file.size > 8 * 1024 * 1024
  });
  return blob.url;
};
