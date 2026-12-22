import { buildDocument } from './doc.js';

const safe = (s) => String(s ?? '').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const esc = (s) => safe(s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const mdText = (blocks) => blocks.map((b) => (b.t === 'h' ? `${'#'.repeat(Math.min(b.level + 2, 6))} ${segs(b.segs)}` : b.t === 'ul' ? b.items.map((i) => `- ${segs(i)}`).join('\n') : segs(b.segs))).join('\n\n');
const segs = (a) => a.map((s) => { const x = safe(s.text); return s.b ? `**${x}**` : s.i ? `*${x}*` : s.c ? `\`${x}\`` : x; }).join('');
const tableMd = (head, rows) => [`| ${head.map(esc).join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.map(esc).join(' | ')} |`)].join('\n');

/** Markdown standard (tableaux GFM). Les graphiques deviennent un tableau récapitulatif min/moy/max/dernier. */
export function exportMarkdown(archive, opts) {
  const { meta, blocks } = buildDocument(archive, opts); const t = meta.t;
  const out = [`# ${safe(meta.title)}`, ...(meta.subtitle ? [`*${safe(meta.subtitle)}*`] : []), '',
    `- **${t.period}** : ${meta.periodText}`, `- **${t.generated}** : ${meta.generatedAt}${meta.generatedBy ? ` ${t.by} ${meta.generatedBy}` : ''}`, `- ${meta.organization}`, ''];
  if (meta.toc) out.push(`## ${t.toc}`, '', ...blocks.map((b) => `${b.n}. ${b.title}`), '');
  for (const b of blocks) {
    out.push(`## ${b.n}. ${safe(b.title)}`, '');
    if (b.kind === 'unavailable') out.push(`> ${b.message}`);
    else if (b.kind === 'text') { const body = mdText(b.md); if (body) out.push(body); if (b.ai) out.push('', `> **${b.ai.label}**`, '', mdText(b.ai.md)); }
    else if (b.kind === 'kpi') out.push(tableMd(b.items.map((i) => i.label), [b.items.map((i) => i.value)]));
    else if (b.kind === 'table') { out.push(b.rows.length ? tableMd(b.columns.map((c) => c.label), b.rows.map((r) => r.map((c) => c.text))) : t.noData); if (b.note) out.push('', `*${b.note}*`); }
    else if (b.kind === 'data-table') {
      for (const n of b.notes) out.push(`> ${safe(n)}`, '');
      out.push(b.empty ? t.noData : tableMd(b.columns.map((c) => c.label), b.rows.map((r) => {
        if (r.t === 'row') return r.cells.map((c) => c.text);
        if (r.t === 'group') return [`${'— '.repeat(r.level)}▸ ${r.text}`, ...Array(b.columns.length - 1).fill('')];
        return [r.label, ...Array(r.span - 1).fill(''), ...r.cells];
      })));
    }
    else if (b.kind === 'chart') { out.push(tableMd([t.series, t.min, t.avg, t.max, t.last], b.legend.map((l) => [`${l.label}${l.unit ? ` (${l.unit})` : ''}${l.error ? ' ⚠' : ''}`, l.min, l.avg, l.max, l.last]))); if (b.partial) out.push('', `*${b.partial}*`); }
    else if (b.kind === 'alerts') {
      if (!b.total) out.push(t.none);
      else { out.push(tableMd(['Module', t.severity.warning, t.severity.error, t.severity.critical], b.groups.map((g) => [g.moduleId, g.counts.warning, g.counts.error, g.counts.critical]))); for (const g of b.groups) out.push('', `**${g.moduleId}**`, '', tableMd(['Date', 'Type', 'Sévérité / Severity'], g.events.map((e) => [e.ts, e.type, e.severity]))); }
    }
    out.push('');
  }
  out.push('---', `${t.archive} ${meta.archiveId} — ${meta.organization}`);
  return `${out.join('\n')}\n`;
}
