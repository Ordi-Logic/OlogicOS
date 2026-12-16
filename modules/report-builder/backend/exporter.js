import { exportHtml } from './export-html.js';
import { exportMarkdown } from './export-md.js';
import { exportPdf } from './export-pdf.js';
import { exportCsv } from './export-csv.js';

export const FORMATS = { html: { mime: 'text/html; charset=utf-8', ext: 'html' }, md: { mime: 'text/markdown; charset=utf-8', ext: 'md' }, pdf: { mime: 'application/pdf', ext: 'pdf' }, csv: { mime: 'text/csv; charset=utf-8', ext: 'csv' } };

/** Nom de fichier ASCII sûr (jamais d'entrée brute dans l'en-tête Content-Disposition). */
export function fileName(archive, ext) {
  const t = archive.templateSnapshot?.name?.en ?? archive.templateSnapshot?.name?.fr ?? 'report';
  const slug = t.normalize('NFD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').toLowerCase().slice(0, 50) || 'report';
  return `${slug}-${new Date(archive.generatedAt).toISOString().slice(0, 10)}.${ext}`;
}

/** → { body: string | Readable, mime, name }. `logo` = data-URI (ou null = marque par défaut). */
export function exportArchive(archive, format, { lang, logo, sectionId } = {}) {
  const f = FORMATS[format]; if (!f) throw Object.assign(new Error('invalid_format'), { statusCode: 400 });
  const opts = { lang: lang === 'en' ? 'en' : lang === 'fr' ? 'fr' : archive.lang ?? 'fr', logo: archive.templateSnapshot?.branding?.logo === 'custom' ? logo : null };
  const body = format === 'csv' ? exportCsv(archive, { ...opts, sectionId }) : format === 'html' ? exportHtml(archive, opts) : format === 'md' ? exportMarkdown(archive, opts) : exportPdf(archive, opts);
  return { body, mime: f.mime, name: fileName(archive, f.ext) };
}
