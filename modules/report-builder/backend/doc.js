// Représentation intermédiaire d'une archive : consommée par les 3 émetteurs (HTML, Markdown, PDF) → fidélité entre formats.
// Rendu uniquement depuis templateSnapshot + resolvedData (jamais depuis l'état courant) : une archive reste identique.
import { chartGeometry, fmtNumber } from './chart-geometry.js';

/** Palette « papier » (fond blanc) : rgb, jamais d'hexadécimal. */
export const PAPER = {
  ink: [30, 36, 48], muted: [96, 106, 122], rule: [208, 214, 224], head: [235, 239, 246], accent: [30, 94, 160],
  ok: [22, 128, 70], warn: [176, 110, 0], danger: [176, 32, 32],
  series: [[30, 94, 160], [200, 90, 20], [22, 128, 70], [130, 60, 170], [176, 32, 32], [0, 130, 140]],
};
export const rgb = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;

export const T = {
  fr: { unavailable: 'Source temporairement indisponible', timeout: 'Source temporairement indisponible (délai dépassé)', toc: 'Sommaire', page: 'Page', of: 'sur', generated: 'Généré le', period: 'Période', by: 'par', ai: 'Analyse automatique (IA)', instance: 'Instance', rows: 'lignes', truncated: 'Affichage tronqué', alerts: 'alertes', none: 'Aucun événement sur la période.', noData: 'Aucune donnée', min: 'Min', avg: 'Moy', max: 'Max', last: 'Dernier', partial: 'Historique partiel sur la fenêtre', severity: { warning: 'Avertissement', error: 'Erreur', critical: 'Critique' }, series: 'Série', forbidden: 'Source non autorisée', archive: 'Archive' },
  en: { unavailable: 'Source temporarily unavailable', timeout: 'Source temporarily unavailable (timed out)', toc: 'Contents', page: 'Page', of: 'of', generated: 'Generated on', period: 'Period', by: 'by', ai: 'Automated analysis (AI)', instance: 'Instance', rows: 'rows', truncated: 'Display truncated', alerts: 'alerts', none: 'No events during the period.', noData: 'No data', min: 'Min', avg: 'Avg', max: 'Max', last: 'Last', partial: 'Partial history over the window', severity: { warning: 'Warning', error: 'Error', critical: 'Critical' }, series: 'Series', forbidden: 'Source not permitted', archive: 'Archive' },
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
  if (type === 'date') s = fmtDate(v, lang);
  else if (type === 'duration') s = fmtDuration(v);
  else if (type === 'pct' && typeof v === 'number') s = `${fmtNumber(v, lang)} %`;
  else if (type === 'number' && typeof v === 'number') s = fmtNumber(v, lang);
  else if (Array.isArray(v)) s = v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(', ');
  else if (typeof v === 'object') s = JSON.stringify(v);
  else s = String(v);
  return s.replace(/\s+/g, ' ').trim().slice(0, 200);
}
export const sevTone = (s) => (['ok', 'up', 'running', 'healthy', 'protected', 'valid'].includes(String(s).toLowerCase()) ? 'ok' : ['failed', 'stale', 'down', 'error', 'critical', 'expired'].includes(String(s).toLowerCase()) ? 'danger' : ['warning', 'degraded', 'stopped', 'paused'].includes(String(s).toLowerCase()) ? 'warn' : null);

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
      case 'executive-summary': return { ...base, kind: 'text', md: parseMarkdown(d.markdown), ai: archive.aiSummaryText ? { label: t.ai, md: parseMarkdown(archive.aiSummaryText) } : null };
      case 'text-notes': return { ...base, kind: 'text', md: parseMarkdown(d.markdown), ai: null };
      case 'kpi-grid': return { ...base, kind: 'kpi', items: (d.items ?? []).map((i) => ({ label: pick(i.label, lang), value: i.status === 'ok' && i.value !== null ? `${fmtNumber(i.value, lang)}${i.unit ? ` ${i.unit}` : ''}` : '—', unavailable: i.status !== 'ok' })) };
      case 'module-table': return { ...base, kind: 'table', columns: d.columns.map((c) => ({ label: pick(c.label, lang), type: c.type })), rows: d.rows.map((row) => d.columns.map((c) => ({ text: fmtCell(row[c.key], c.type, lang), tone: c.type === 'status' ? sevTone(row[c.key]) : null }))), total: d.total, truncated: !!d.truncated, note: d.truncated ? `${t.truncated} (${d.rows.length}/${d.total} ${t.rows})` : '' };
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
