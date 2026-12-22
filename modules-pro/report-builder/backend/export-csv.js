// Export CSV d'une section « base de données », depuis les valeurs archivées (non formatées) : UTF-8 avec BOM pour Excel.
// Colonnes de niveaux de regroupement en préfixe. Séparateur `;` et virgule décimale en français, `,` et point en anglais.
import { T } from './doc.js';
import { toNumber } from './dataReportEngine.js';

const fail = (code, statusCode) => Object.assign(new Error(code), { code, statusCode });
const NUMERIC_FORMATS = new Set(['number', 'currency']);
const csvSections = (archive) => (archive.templateSnapshot?.sections ?? []).filter((s) => s.type === 'database_query_report' && archive.resolvedData?.[s.id]?.status === 'ok' && archive.resolvedData[s.id].data?.tree);

export function exportCsv(archive, { lang = 'fr', sectionId } = {}) {
  const t = T[lang] ?? T.fr;
  const sections = csvSections(archive);
  const section = sectionId ? sections.find((s) => s.id === sectionId) : sections[0];
  if (!section) throw fail('no_data_section', 404);
  const d = archive.resolvedData[section.id].data;
  const sep = lang === 'en' ? ',' : ';';
  const num = (n) => (lang === 'en' ? String(n) : String(n).replace('.', ','));
  const text = (v) => {
    let s = String(v);
    // Injection de formules : un tableur évalue toute cellule commençant par = + - @ (ou tabulation / retour chariot).
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /["\r\n;,]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  const cell = (v, numeric = false) => {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number') return text0(num(v));
    if (numeric && toNumber(v) !== null) return text0(num(v));
    return text(v);
  };
  const text0 = (s) => (s.includes(sep) ? `"${s}"` : s);
  const lines = [];
  const levels = d.groupBy.map((g) => text(g.label));
  if (d.summaryOnly) {
    lines.push([...levels, text(t.count), ...d.aggregations.map((a) => text(a.label || (a.field === '*' ? t.ops.count : `${t.ops[a.operation]} ${a.field}`)))]);
    const walk = (node, keys) => {
      for (const child of node.children) {
        const path = [...keys, cell(child.key)];
        if (child.children) walk(child, path);
        else lines.push([...path, String(child.count), ...child.aggs.map((v) => cell(v))]);
      }
    };
    walk(d.tree, []);
  } else {
    lines.push([...levels, ...d.columns.map((c) => text(c.label))]);
    const walk = (node, keys) => {
      if (node.children) { for (const child of node.children) walk(child, [...keys, cell(child.key)]); return; }
      for (const r of node.rows ?? []) lines.push([...keys, ...r.map((v, i) => cell(v, NUMERIC_FORMATS.has(d.columns[i].format)))]);
    };
    walk(d.tree, []);
  }
  return `﻿${lines.map((l) => l.join(sep)).join('\r\n')}\r\n`;
}
