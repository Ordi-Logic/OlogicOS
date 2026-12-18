// Représentation intermédiaire d'une archive : consommée par les 3 émetteurs (HTML, Markdown, PDF) → fidélité entre formats.
// Rendu uniquement depuis templateSnapshot + resolvedData (jamais depuis l'état courant) : une archive reste identique.
import { chartGeometry, fmtNumber } from './chart-geometry.js';

/** Palette « papier » (fond blanc) : rgb, jamais d'hexadécimal. */
export const PAPER = {
  ink: [30, 36, 48], muted: [96, 106, 122], rule: [208, 214, 224], head: [235, 239, 246], accent: [30, 94, 160],
  ok: [22, 128, 70], warn: [176, 110, 0], danger: [176, 32, 32],
  group1: [243, 246, 250], group2: [249, 250, 253],
  series: [[30, 94, 160], [200, 90, 20], [22, 128, 70], [130, 60, 170], [176, 32, 32], [0, 130, 140]],
};
export const rgb = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;

export const T = {
  fr: { unavailable: 'Source temporairement indisponible', timeout: 'Source temporairement indisponible (délai dépassé)', toc: 'Sommaire', page: 'Page', of: 'sur', generated: 'Généré le', period: 'Période', by: 'par', ai: 'Analyse automatique (IA)', instance: 'Instance', rows: 'lignes', truncated: 'Affichage tronqué', alerts: 'alertes', none: 'Aucun événement sur la période.', noData: 'Aucune donnée', min: 'Min', avg: 'Moy', max: 'Max', last: 'Dernier', partial: 'Historique partiel sur la fenêtre', partialInstances: 'Attention : certaines instances n’ont pas répondu et sont absentes de ce tableau.', severity: { warning: 'Avertissement', error: 'Erreur', critical: 'Critique' }, series: 'Série', forbidden: 'Source non autorisée', archive: 'Archive', subtotal: 'Sous-total', grandTotal: 'Total général', count: 'Nombre', emptyGroup: '(vide)', yes: 'Oui', no: 'Non', ops: { count: 'Nombre', sum: 'Somme', avg: 'Moyenne', min: 'Min', max: 'Max' }, sourceTruncated: 'Attention : extraction plafonnée. Lignes et totaux calculés sur les {n} premières lignes seulement.', displayTruncated: 'Lignes de détail tronquées dans cette archive ; les totaux portent sur toutes les lignes extraites.', dbSkipped: 'Données non interrogées dans cet aperçu : utiliser « Aperçu en direct (25 lignes) » dans la section.', pdfTruncated: 'Tableau interrompu : limite de pages du PDF atteinte. Utiliser l’export CSV pour le détail complet.' },
  en: { unavailable: 'Source temporarily unavailable', timeout: 'Source temporarily unavailable (timed out)', toc: 'Contents', page: 'Page', of: 'of', generated: 'Generated on', period: 'Period', by: 'by', ai: 'Automated analysis (AI)', instance: 'Instance', rows: 'rows', truncated: 'Display truncated', alerts: 'alerts', none: 'No events during the period.', noData: 'No data', min: 'Min', avg: 'Avg', max: 'Max', last: 'Last', partial: 'Partial history over the window', partialInstances: 'Warning: some instances did not respond and are missing from this table.', severity: { warning: 'Warning', error: 'Error', critical: 'Critical' }, series: 'Series', forbidden: 'Source not permitted', archive: 'Archive', subtotal: 'Subtotal', grandTotal: 'Grand total', count: 'Count', emptyGroup: '(empty)', yes: 'Yes', no: 'No', ops: { count: 'Count', sum: 'Sum', avg: 'Average', min: 'Min', max: 'Max' }, sourceTruncated: 'Warning: extraction was capped. Rows and totals cover the first {n} rows only.', displayTruncated: 'Detail rows were truncated in this archive; totals cover all extracted rows.', dbSkipped: 'Data not queried in this preview: use “Live preview (25 rows)” in the section.', pdfTruncated: 'Table interrupted: PDF page limit reached. Use the CSV export for the full detail.' },
};
const pick = (l, lang) => (l && typeof l === 'object' ? l[lang] ?? l.en ?? l.fr ?? '' : String(l ?? ''));
const loc = (lang) => (lang === 'en' ? 'en-US' : 'fr-FR');

export function fmtDate(v, lang, withTime = true) {
  const d = new Date(v); if (Number.isNaN(d.getTime())) return String(v ?? '');
  return new Intl.DateTimeFormat(loc(lang), { dateStyle: 'medium', ...(withTime ? { timeStyle: 'short' } : {}) }).format(d);
}
function fmtDuration(sec) {
  const s = Number(sec); if (!Number.isFinite(s)) return '';
  const d = Math.floor(s / 86400); const h = Math.floor((s % 86400) / 3600); const m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}
/** Cellule → texte (borné, sans retour ligne). */
export function fmtCell(v, type, lang) {
  if (v === null || v === undefined || v === '') return '—';
  let s;
  if (type === 'bool' && typeof v === 'boolean') s = (T[lang] ?? T.fr)[v ? 'yes' : 'no'];
  else if (type === 'date') s = fmtDate(v, lang);
  else if (type === 'duration') s = fmtDuration(v);
  else if (type === 'pct' && typeof v === 'number') s = `${fmtNumber(v, lang)} %`;
  else if (type === 'number' && typeof v === 'number') s = fmtNumber(v, lang);
  else if (Array.isArray(v)) s = v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(', ');
  else if (typeof v === 'object') s = JSON.stringify(v);
  else s = String(v);
  return s.replace(/\s+/g, ' ').trim().slice(0, 200);
}
export const sevTone = (s) => (['ok', 'up', 'running', 'healthy', 'protected', 'valid', 'active', 'success', 'unchanged'].includes(String(s).toLowerCase()) ? 'ok' : ['failed', 'failure', 'not_found', 'stale', 'down', 'error', 'critical', 'expired'].includes(String(s).toLowerCase()) ? 'danger' : ['warning', 'degraded', 'stopped', 'paused'].includes(String(s).toLowerCase()) ? 'warn' : null);

/** Markdown restreint → blocs { t:'h'|'p'|'ul', … } avec segments inline { text, b, i, c }. Aucun HTML, aucun lien actif. */
export function parseMarkdown(md) {
  const out = []; let list = null;
  const inline = (s) => {
    const segs = []; const re = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]*\]\([^)]*\))/g; let last = 0; let m;
    while ((m = re.exec(s))) {
      if (m.index > last) segs.push({ text: s.slice(last, m.index) });
      const t = m[0];
      if (t.startsWith('**')) segs.push({ text: t.slice(2, -2), b: true });
      else if (t.startsWith('`')) segs.push({ text: t.slice(1, -1), c: true });
      else if (t.startsWith('[')) segs.push({ text: t.slice(1, t.indexOf(']')) });
      else segs.push({ text: t.slice(1, -1), i: true });
      last = m.index + t.length;
    }
    if (last < s.length) segs.push({ text: s.slice(last) });
    return segs;
  };
  for (const raw of String(md ?? '').split(/\r?\n/)) {
    const line = raw.trimEnd();
    const h = /^(#{1,3})\s+(.*)$/.exec(line); const li = /^\s*[-*]\s+(.*)$/.exec(line);
    if (li) { if (!list) { list = { t: 'ul', items: [] }; out.push(list); } list.items.push(inline(li[1])); continue; }
    list = null;
    if (h) out.push({ t: 'h', level: h[1].length, segs: inline(h[2]) });
    else if (line.trim()) { const prev = out[out.length - 1]; if (prev?.t === 'p' && prev.open) prev.segs.push({ text: ' ' }, ...inline(line)); else out.push({ t: 'p', open: true, segs: inline(line) }); }
    else if (out[out.length - 1]?.t === 'p') out[out.length - 1].open = false;
  }
  return out.map(({ open, ...r }) => r);
}

// ── Section « données de base de données » ──────────────────────────────────────────────────────────
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
// Intl sépare les milliers par une espace fine insécable, absente du jeu WinAnsi des polices PDF.
const plainSpaces = (s) => s.replace(/[  ]/g, ' ');
function fmtValue(v, col, lang) {
  if (v === null || v === undefined || v === '') return '—';
  const format = col?.format ?? 'number';
  if (format === 'number' || format === 'currency') {
    const n = typeof v === 'number' ? v : Number(v);
    if (!Number.isFinite(n)) return fmtCell(v, 'text', lang);
    return plainSpaces(new Intl.NumberFormat(loc(lang), format === 'currency' ? { style: 'currency', currency: col.currency ?? 'CAD', currencyDisplay: 'narrowSymbol' } : { maximumFractionDigits: 2 }).format(n));
  }
  if (format === 'date' || format === 'datetime') {
    const date = new Date(v);
    if (Number.isNaN(date.getTime())) return fmtCell(v, 'text', lang);
    return plainSpaces(new Intl.DateTimeFormat(loc(lang), { dateStyle: 'medium', ...(format === 'datetime' ? { timeStyle: 'short' } : {}), ...(DATE_ONLY_RE.test(String(v)) ? { timeZone: 'UTC' } : {}) }).format(date));
  }
  if (format === 'boolean') {
    if ([true, 1, '1', 'true', 't'].includes(v)) return (T[lang] ?? T.fr).yes;
    if ([false, 0, '0', 'false', 'f'].includes(v)) return (T[lang] ?? T.fr).no;
  }
  return fmtCell(v, 'text', lang);
}

function dataTable(d, lang, t) {
  const groups = d.groupBy;
  const aggCol = (a) => {
    if (a.operation === 'count') return null;
    const c = d.columns.find((x) => x.field === a.field);
    return c && (c.format === 'currency' || c.format === 'number') ? c : null;
  };
  const aggLabel = (a) => a.label || (a.field === '*' ? t.ops.count : `${t.ops[a.operation]} ${d.columns.find((x) => x.field === a.field)?.label ?? a.field}`);
  const aggText = (node, i) => fmtValue(node.aggs[i], aggCol(d.aggregations[i]), lang);
  const keyText = (key, depth) => (key === null ? t.emptyGroup : fmtValue(key, d.columns.find((x) => x.field === groups[depth].field) ?? { format: 'text' }, lang));
  const notes = [];
  if (d.sourceTruncated) notes.push(t.sourceTruncated.replace('{n}', String(d.rowCount)));
  if (d.displayTruncated) notes.push(t.displayTruncated);
  const rows = [];

  if (d.summaryOnly) {
    const columns = [...groups.map((g) => ({ label: g.label, align: 'left', width: 2 })), { label: t.count, align: 'right', width: 1 }, ...d.aggregations.map((a) => ({ label: aggLabel(a), align: 'right', width: 1.5 }))];
    const values = (node) => [String(node.count), ...d.aggregations.map((_, i) => aggText(node, i))];
    const walk = (node, keys) => {
      for (const child of node.children) {
        const path = [...keys, keyText(child.key, keys.length)];
        if (!child.children) { rows.push({ t: 'row', cells: [...path, ...values(child)].map((text) => ({ text, tone: null })) }); continue; }
        walk(child, path);
        rows.push({ t: 'subtotal', level: keys.length, label: `${t.subtotal} ${path[path.length - 1]}`, span: groups.length, cells: values(child) });
      }
    };
    walk(d.tree, []);
    rows.push({ t: 'total', level: 0, label: t.grandTotal, span: groups.length, cells: values(d.tree) });
    return { kind: 'data-table', columns, rows, notes, empty: d.tree.count === 0 };
  }

  const columns = d.columns.map((c) => ({ label: c.label, align: c.align, width: c.width }));
  // Chaque agrégat est posé sous sa colonne quand c'est possible ; les autres suivent le libellé du sous-total.
  const slots = new Map(); const loose = [];
  d.aggregations.forEach((a, i) => {
    const j = d.columns.findIndex((c, k) => k > 0 && c.field === a.field && !slots.has(k));
    if (j > 0) slots.set(j, i); else loose.push(i);
  });
  const span = slots.size ? Math.min(...slots.keys()) : columns.length;
  const totals = (node, kind, level, title) => ({
    t: kind, level, span,
    label: [`${title} (${node.count})`, ...loose.map((i) => `${aggLabel(d.aggregations[i])} : ${aggText(node, i)}`)].join(' · '),
    cells: columns.slice(span).map((_, k) => (slots.has(span + k) ? aggText(node, slots.get(span + k)) : '')),
  });
  const walk = (node, depth) => {
    if (!node.children) {
      for (const r of node.rows ?? []) rows.push({ t: 'row', cells: r.map((v, k) => ({ text: fmtValue(v, d.columns[k], lang), tone: d.columns[k].format === 'badge' ? sevTone(v) : null })) });
      return;
    }
    node.children.forEach((child, i) => {
      const key = keyText(child.key, depth);
      rows.push({ t: 'group', level: depth, text: `${groups[depth].label} : ${key}`, pageBreak: groups[depth].pageBreakBetweenGroups && i > 0 });
      walk(child, depth + 1);
      rows.push(totals(child, 'subtotal', depth, `${t.subtotal} ${key}`));
    });
  };
  walk(d.tree, 0);
  rows.push(totals(d.tree, 'total', 0, t.grandTotal));
  return { kind: 'data-table', columns, rows, notes, empty: d.tree.count === 0 };
}

/** archive → { meta, blocks[] } dans la langue demandée. */
export function buildDocument(archive, { lang = archive.lang ?? 'fr', logo = null } = {}) {
  const t = T[lang] ?? T.fr;
  const snap = archive.templateSnapshot; const b = snap.branding ?? {};
  const meta = {
    lang, t, title: pick(b.title, lang) || pick(snap.name, lang), subtitle: pick(b.subtitle, lang), organization: archive.organizationName ?? 'Ordi-Logic', logo,
    orientation: b.orientation ?? 'portrait', format: b.format ?? 'A4', toc: b.toc !== false, footerPagination: b.footerPagination !== false,
    generatedAt: fmtDate(archive.generatedAt, lang), generatedBy: archive.generatedBy ?? '', periodText: `${fmtDate(archive.periodStart, lang)} → ${fmtDate(archive.periodEnd, lang)}`,
    archiveId: archive.id ?? '',
  };
  const blocks = snap.sections.map((s, n) => {
    const r = archive.resolvedData?.[s.id] ?? { status: 'unavailable' };
    const base = { id: s.id, type: s.type, n: n + 1, title: pick(s.title, lang) || s.type };
    if (r.status !== 'ok' && s.type !== 'kpi-grid') return { ...base, kind: 'unavailable', message: r.status === 'timeout' ? t.timeout : t.unavailable };
    const d = r.data ?? {};
    switch (s.type) {
      case 'database_query_report': return d.skipped ? { ...base, kind: 'unavailable', message: t.dbSkipped } : { ...base, title: pick(s.title, lang) || s.config.source.database, ...dataTable(d, lang, t) };
      case 'executive-summary': return { ...base, kind: 'text', md: parseMarkdown(d.markdown), ai: archive.aiSummaryText ? { label: t.ai, md: parseMarkdown(archive.aiSummaryText) } : null };
      case 'text-notes': return { ...base, kind: 'text', md: parseMarkdown(d.markdown), ai: null };
      case 'kpi-grid': return { ...base, kind: 'kpi', items: (d.items ?? []).map((i) => ({ label: pick(i.label, lang), value: i.status === 'ok' && i.value !== null ? `${fmtNumber(i.value, lang)}${i.unit ? ` ${i.unit}` : ''}` : '—', unavailable: i.status !== 'ok' })) };
      case 'module-table': return { ...base, kind: 'table', columns: d.columns.map((c) => ({ label: pick(c.label, lang), type: c.type })), rows: d.rows.map((row) => d.columns.map((c) => ({ text: fmtCell(row[c.key], c.type, lang), tone: c.type === 'status' ? sevTone(row[c.key]) : null }))), total: d.total, truncated: !!d.truncated, note: [d.truncated ? `${t.truncated} (${d.rows.length}/${d.total} ${t.rows})` : '', d.partial ? t.partialInstances : ''].filter(Boolean).join(' · ') };
      case 'chart-block': {
        const geo = chartGeometry(d);
        return { ...base, kind: 'chart', geo, partial: d.partial ? t.partial : '', times: d.times,
          legend: d.series.map((x, i) => ({ label: x.label, unit: x.unit, color: PAPER.series[i % 6], stats: x.stats, error: x.error ?? null, min: fmtNumber(x.stats.min, lang), avg: fmtNumber(x.stats.avg, lang), max: fmtNumber(x.stats.max, lang), last: fmtNumber(x.stats.last, lang) })),
          xLabels: geo.xTicks.map((k) => ({ x: k.x, text: fmtDate(k.t, lang, d.range === '24h') })), yLabels: geo.yTicks.map((k) => ({ y: k.y, text: fmtNumber(k.v, lang) })) };
      }
      case 'alerts-digest': return { ...base, kind: 'alerts', total: d.total, groups: d.groups.map((g) => ({ moduleId: g.moduleId, counts: g.counts, events: g.events.map((e) => ({ ts: fmtDate(e.ts, lang), type: e.type, severity: t.severity[e.severity] ?? e.severity, tone: e.severity === 'warning' ? 'warn' : 'danger' })) })) };
    }
    return { ...base, kind: 'unavailable', message: t.unavailable };
  });
  return { meta, blocks };
}
