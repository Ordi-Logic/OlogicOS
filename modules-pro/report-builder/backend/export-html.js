import { buildDocument, PAPER, rgb } from './doc.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const segsHtml = (a) => a.map((s) => { const t = esc(s.text); return s.b ? `<strong>${t}</strong>` : s.i ? `<em>${t}</em>` : s.c ? `<code>${t}</code>` : t; }).join('');
const mdHtml = (blocks) => blocks.map((b) => (b.t === 'h' ? `<h${Math.min(b.level + 2, 5)}>${segsHtml(b.segs)}</h${Math.min(b.level + 2, 5)}>` : b.t === 'ul' ? `<ul>${b.items.map((i) => `<li>${segsHtml(i)}</li>`).join('')}</ul>` : `<p>${segsHtml(b.segs)}</p>`)).join('');
const TONE = { ok: PAPER.ok, warn: PAPER.warn, danger: PAPER.danger };

/** Marque par défaut (vectorielle, aucune ressource externe). */
export const DEFAULT_LOGO_SVG = `<svg class="logo" viewBox="0 0 40 40" role="img" aria-label="OlogicOS"><circle cx="20" cy="20" r="16" fill="none" stroke="${rgb(PAPER.accent)}" stroke-width="4"/><circle cx="20" cy="20" r="6" fill="${rgb(PAPER.accent)}"/></svg>`;

export const PAPER_CSS = `
:root{--ink:${rgb(PAPER.ink)};--muted:${rgb(PAPER.muted)};--rule:${rgb(PAPER.rule)};--head:${rgb(PAPER.head)};--accent:${rgb(PAPER.accent)}}
*{box-sizing:border-box}
body{margin:0;background:white;color:var(--ink);font:11pt/1.45 "Helvetica Neue",Helvetica,Arial,sans-serif}
.page{max-width:210mm;margin:0 auto;padding:14mm 12mm}
.rb-landscape .page{max-width:297mm}
header.cover{display:flex;gap:14px;align-items:center;border-bottom:2px solid var(--accent);padding-bottom:10px;margin-bottom:14px}
.logo{width:44px;height:44px;flex:none}img.logo{object-fit:contain}
h1{font-size:20pt;margin:0}h2{font-size:14pt;margin:22px 0 8px;border-bottom:1px solid var(--rule);padding-bottom:3px}h3,h4,h5{margin:12px 0 4px}
.sub{color:var(--muted);margin:2px 0 0}.meta{color:var(--muted);font-size:9.5pt;margin:6px 0 0}
nav.toc ol{margin:4px 0 0;padding-left:20px}nav.toc a{color:var(--ink);text-decoration:none}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px}
.kpi{border:1px solid var(--rule);border-radius:4px;padding:8px 10px;break-inside:avoid}.kpi b{display:block;font-size:17pt}.kpi span{color:var(--muted);font-size:9pt}
table{width:100%;border-collapse:collapse;font-size:9.5pt}th{background:var(--head);text-align:left}th,td{border:1px solid var(--rule);padding:3px 6px;vertical-align:top}
thead{display:table-header-group}tr{break-inside:avoid}
.ok{color:${rgb(PAPER.ok)}}.warn{color:${rgb(PAPER.warn)}}.danger{color:${rgb(PAPER.danger)}}
.unavail{border:1px dashed var(--muted);border-radius:4px;padding:8px 10px;color:var(--muted);font-style:italic}
.ai{border-left:3px solid var(--accent);padding:2px 10px;margin-top:10px;background:var(--head)}.ai small{color:var(--muted)}
.chart{break-inside:avoid}.chart svg{width:100%;height:auto}.legend{font-size:9pt;margin:4px 0}.note{color:var(--muted);font-size:9pt}
code{font-family:Menlo,Consolas,monospace;font-size:9pt}
footer.doc{margin-top:20px;border-top:1px solid var(--rule);padding-top:6px;color:var(--muted);font-size:9pt}
section.blk{break-inside:auto}
table.data{table-layout:fixed;margin-bottom:6px}table.data td,table.data th{overflow-wrap:anywhere}table.data.brk{break-before:page}
table.data .al-right{text-align:right}table.data .al-center{text-align:center}
table.data tr.grp td{font-weight:bold;color:var(--accent);background:var(--head)}
table.data tr.grp.l1 td{padding-left:18px;background:${rgb(PAPER.group1)}}table.data tr.grp.l2 td{padding-left:30px;background:${rgb(PAPER.group2)}}
table.data tr.sub td,table.data tr.tot td{font-weight:bold}table.data tr.tot td{background:var(--head);border-top:2px solid var(--accent)}
.note.alert{color:${rgb(PAPER.warn)}}
@page{margin:14mm}
@media print{.page{max-width:none;padding:0}h2{break-after:avoid}.kpi,.chart,table,.unavail{break-inside:avoid}table.data{break-inside:auto}}
`;

export function chartSvg(b, { width = 640 } = {}) {
  const g = b.geo; const ink = rgb(PAPER.muted); const rule = rgb(PAPER.rule);
  const parts = [`<svg viewBox="0 0 ${g.width} ${g.height}" role="img" aria-label="${esc(b.title)}" width="${width}">`];
  for (const y of b.yLabels.map((l, i) => ({ ...l, y: g.yTicks[i].y }))) parts.push(`<line x1="${g.plot.x}" x2="${g.plot.x + g.plot.w}" y1="${y.y}" y2="${y.y}" stroke="${rule}" stroke-width="0.6"/><text x="${g.plot.x - 4}" y="${y.y + 3}" font-size="8" text-anchor="end" fill="${ink}">${esc(y.text)}</text>`);
  for (const x of b.xLabels) parts.push(`<text x="${x.x}" y="${g.height - 6}" font-size="8" text-anchor="middle" fill="${ink}">${esc(x.text)}</text>`);
  for (const l of g.lines) for (const seg of l.segments) {
    const color = rgb(PAPER.series[l.index % 6]);
    parts.push(seg.length === 1 ? `<circle cx="${seg[0][0]}" cy="${seg[0][1]}" r="1.6" fill="${color}"/>` : `<polyline points="${seg.map((p) => p.join(',')).join(' ')}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linejoin="round"/>`);
  }
  parts.push('</svg>');
  return parts.join('');
}

function dataTableHtml(b, t) {
  const total = b.columns.reduce((a, c) => a + c.width, 0);
  const al = (c) => (c?.align && c.align !== 'left' ? ` class="al-${c.align}"` : '');
  const open = (brk) => `<table class="data${brk ? ' brk' : ''}"><colgroup>${b.columns.map((c) => `<col style="width:${((c.width / total) * 100).toFixed(2)}%">`).join('')}</colgroup><thead><tr>${b.columns.map((c) => `<th${al(c)}>${esc(c.label)}</th>`).join('')}</tr></thead><tbody>`;
  const notes = b.notes.map((n) => `<p class="note alert">${esc(n)}</p>`).join('');
  if (b.empty) return `${notes}<p class="note">${esc(t.noData)}</p>`;
  let out = notes + open(false);
  for (const r of b.rows) {
    if (r.t === 'group') out += `${r.pageBreak ? `</tbody></table>${open(true)}` : ''}<tr class="grp l${r.level}"><td colspan="${b.columns.length}">${esc(r.text)}</td></tr>`;
    else if (r.t === 'row') out += `<tr>${r.cells.map((c, i) => `<td class="al-${b.columns[i].align}${c.tone ? ` ${c.tone}` : ''}">${esc(c.text)}</td>`).join('')}</tr>`;
    else out += `<tr class="${r.t === 'total' ? 'tot' : 'sub'}"><td colspan="${r.span}">${esc(r.label)}</td>${r.cells.map((c, i) => `<td${al(b.columns[r.span + i])}>${esc(c)}</td>`).join('')}</tr>`;
  }
  return `${out}</tbody></table>`;
}

function blockHtml(b, t) {
  const head = `<h2 id="s-${esc(b.id)}">${b.n}. ${esc(b.title)}</h2>`;
  let body = '';
  if (b.kind === 'unavailable') body = `<div class="unavail">${esc(b.message)}</div>`;
  else if (b.kind === 'text') body = mdHtml(b.md) + (b.ai ? `<div class="ai"><small>${esc(b.ai.label)}</small>${mdHtml(b.ai.md)}</div>` : '');
  else if (b.kind === 'kpi') body = `<div class="kpis">${b.items.map((i) => `<div class="kpi"><b${i.unavailable ? ' class="warn"' : ''}>${esc(i.value)}</b><span>${esc(i.label)}</span></div>`).join('')}</div>`;
  else if (b.kind === 'table') body = b.rows.length
    ? `<table><thead><tr>${b.columns.map((c) => `<th>${esc(c.label)}</th>`).join('')}</tr></thead><tbody>${b.rows.map((r) => `<tr>${r.map((c) => `<td${c.tone ? ` class="${c.tone}"` : ''}>${esc(c.text)}</td>`).join('')}</tr>`).join('')}</tbody></table>${b.note ? `<p class="note">${esc(b.note)}</p>` : ''}`
    : `<p class="note">${esc(t.noData)}</p>`;
  else if (b.kind === 'data-table') body = dataTableHtml(b, t);
  else if (b.kind === 'chart') body = `<div class="chart">${chartSvg(b)}<div class="legend">${b.legend.map((l, i) => `<span style="color:${rgb(PAPER.series[i % 6])}">■</span> ${esc(l.label)}${l.unit ? ` (${esc(l.unit)})` : ''} — ${t.min} ${esc(l.min)} · ${t.avg} ${esc(l.avg)} · ${t.max} ${esc(l.max)} · ${t.last} ${esc(l.last)}${l.error ? ' ⚠' : ''}`).join('<br>')}</div>${b.partial ? `<p class="note">${esc(b.partial)}</p>` : ''}</div>`;
  else if (b.kind === 'alerts') body = !b.total ? `<p class="note">${esc(t.none)}</p>`
    : `<table><thead><tr><th>Module</th><th>${esc(t.severity.warning)}</th><th>${esc(t.severity.error)}</th><th>${esc(t.severity.critical)}</th></tr></thead><tbody>${b.groups.map((g) => `<tr><td>${esc(g.moduleId)}</td><td>${g.counts.warning}</td><td>${g.counts.error}</td><td>${g.counts.critical}</td></tr>`).join('')}</tbody></table>${b.groups.map((g) => `<h4>${esc(g.moduleId)}</h4><table><tbody>${g.events.map((e) => `<tr><td>${esc(e.ts)}</td><td>${esc(e.type)}</td><td class="${e.tone}">${esc(e.severity)}</td></tr>`).join('')}</tbody></table>`).join('')}`;
  return `<section class="blk">${head}${body}</section>`;
}

/** Fragment du document (sans <html>) : réutilisé par l'export autonome. */
export function renderBody(doc) {
  const { meta, blocks } = doc; const t = meta.t;
  const logo = meta.logo ? `<img class="logo" alt="" src="${esc(meta.logo)}">` : DEFAULT_LOGO_SVG;
  return `<div class="page"><header class="cover">${logo}<div><h1>${esc(meta.title)}</h1>${meta.subtitle ? `<p class="sub">${esc(meta.subtitle)}</p>` : ''}<p class="meta">${esc(meta.organization)} — ${esc(t.period)} : ${esc(meta.periodText)} — ${esc(t.generated)} ${esc(meta.generatedAt)}${meta.generatedBy ? ` ${esc(t.by)} ${esc(meta.generatedBy)}` : ''}</p></div></header>`
    + (meta.toc ? `<nav class="toc"><strong>${esc(t.toc)}</strong><ol>${blocks.map((b) => `<li><a href="#s-${esc(b.id)}">${esc(b.title)}</a></li>`).join('')}</ol></nav>` : '')
    + blocks.map((b) => blockHtml(b, t)).join('')
    + `<footer class="doc">${esc(t.archive)} ${esc(meta.archiveId)} — ${esc(meta.organization)}</footer></div>`;
}

/** HTML autonome : un seul fichier, CSS et SVG embarqués, aucune ressource externe ni script. */
export function exportHtml(archive, opts) {
  const doc = buildDocument(archive, opts);
  const { meta } = doc;
  const size = `@page{size:${meta.format} ${meta.orientation}}`;
  return `<!DOCTYPE html>\n<html lang="${meta.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(meta.title)}</title><style>${PAPER_CSS}${size}</style></head><body class="rb-${meta.orientation}">${renderBody(doc)}</body></html>\n`;
}
