// PDF vectoriel (pdfkit, polices standard : accents latins OK). En-tête/pied de page sur chaque page, sommaire, tableaux à en-tête répété.
import PDFDocument from 'pdfkit';
import { buildDocument, PAPER } from './doc.js';

const SIZES = { A4: [595.28, 841.89], Letter: [612, 792] };
const MAX_PAGES = 300;
/** Polices standard = WinAnsi : remplace les caractères hors jeu par '?'. */
const clean = (s) => String(s ?? '').replace(/[^ -~ -ÿ–—‘’“”•…€™]/g, (c) => ({ '→': '->', '■': '■', '⚠': '!' }[c] ?? '?')).replace(/■/g, '•');
const dataBuf = (uri) => { const m = /^data:image\/(png|jpeg);base64,(.+)$/.exec(uri ?? ''); return m ? Buffer.from(m[2], 'base64') : null; };

/** Retourne un flux Readable (PDFDocument) à piper vers la réponse. */
export function exportPdf(archive, opts) {
  const { meta, blocks } = buildDocument(archive, opts); const t = meta.t;
  let [W, H] = SIZES[meta.format] ?? SIZES.A4;
  if (meta.orientation === 'landscape') [W, H] = [H, W];
  const M = { l: 42, r: 42, t: 64, b: 56 };
  const doc = new PDFDocument({ size: [W, H], margins: { top: M.t, bottom: M.b, left: M.l, right: M.r }, bufferPages: true, autoFirstPage: true, info: { Title: clean(meta.title), Author: clean(meta.organization), Creator: 'OlogicOS Report Studio' } });
  const CW = W - M.l - M.r;
  const ink = PAPER.ink; const muted = PAPER.muted;
  let pages = 1;
  doc.on('pageAdded', () => { pages += 1; if (pages > MAX_PAGES) throw new Error('page_limit'); });
  const room = (h) => { if (doc.y + h > H - M.b) doc.addPage(); };
  const text = (s, o = {}) => doc.font(o.bold ? 'Helvetica-Bold' : o.italic ? 'Helvetica-Oblique' : 'Helvetica').fontSize(o.size ?? 10).fillColor(o.color ?? ink).text(clean(s), o.x ?? M.l, o.y, { width: o.width ?? CW, align: o.align ?? 'left', lineBreak: o.lineBreak !== false, ...(o.continued ? { continued: true } : {}) });

  // Couverture
  const logo = dataBuf(meta.logo);
  let tx = M.l;
  try { if (logo) { doc.image(logo, M.l, doc.y, { fit: [40, 40] }); tx = M.l + 52; } else { doc.circle(M.l + 20, doc.y + 20, 15).lineWidth(4).strokeColor(PAPER.accent).stroke(); doc.circle(M.l + 20, doc.y + 20, 6).fillColor(PAPER.accent).fill(); tx = M.l + 52; } } catch { tx = M.l; }
  const y0 = doc.y;
  text(meta.title, { bold: true, size: 20, x: tx, y: y0, width: W - M.r - tx });
  if (meta.subtitle) text(meta.subtitle, { size: 11, color: muted, x: tx, width: W - M.r - tx });
  text(`${meta.organization} - ${t.period} : ${meta.periodText}`, { size: 9, color: muted, x: tx, width: W - M.r - tx });
  text(`${t.generated} ${meta.generatedAt}${meta.generatedBy ? ` ${t.by} ${meta.generatedBy}` : ''}`, { size: 9, color: muted, x: tx, width: W - M.r - tx });
  doc.y = Math.max(doc.y, y0 + 48) + 6;
  doc.moveTo(M.l, doc.y).lineTo(W - M.r, doc.y).lineWidth(1.5).strokeColor(PAPER.accent).stroke();
  doc.moveDown(0.8);
  if (meta.toc) { text(t.toc, { bold: true, size: 12 }); for (const b of blocks) text(`${b.n}. ${b.title}`, { size: 10, x: M.l + 10, width: CW - 10 }); doc.moveDown(0.5); }

  const heading = (b) => { room(60); doc.moveDown(0.6); text(`${b.n}. ${b.title}`, { bold: true, size: 14 }); doc.moveTo(M.l, doc.y + 1).lineTo(W - M.r, doc.y + 1).lineWidth(0.6).strokeColor(PAPER.rule).stroke(); doc.moveDown(0.5); };
  const md = (arr) => { for (const p of arr) {
    if (p.t === 'h') { room(30); text(p.segs.map((s) => s.text).join(''), { bold: true, size: 11.5 }); }
    else if (p.t === 'ul') for (const it of p.items) { room(16); text(`• ${it.map((s) => s.text).join('')}`, { x: M.l + 10, width: CW - 10 }); }
    else { room(18); text(p.segs.map((s) => s.text).join('')); }
    doc.moveDown(0.3);
  } };

  const table = (cols, rows) => {
    const n = cols.length; const w = CW / n; const pad = 3;
    const rowH = (cells, bold) => Math.max(...cells.map((c) => doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5).heightOfString(clean(c), { width: w - pad * 2 }))) + pad * 2;
    const drawRow = (cells, { head = false, tones = [] } = {}) => {
      const h = rowH(cells, head); room(h);
      const y = doc.y;
      if (head) doc.rect(M.l, y, CW, h).fillColor(PAPER.head).fill();
      cells.forEach((c, i) => { doc.rect(M.l + i * w, y, w, h).lineWidth(0.4).strokeColor(PAPER.rule).stroke(); doc.font(head ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5).fillColor(tones[i] ? PAPER[tones[i]] : ink).text(clean(c), M.l + i * w + pad, y + pad, { width: w - pad * 2, lineBreak: true }); });
      doc.y = y + h;
    };
    const header = () => drawRow(cols, { head: true });
    room(40); header();
    for (const r of rows) {
      const cells = r.map((c) => c.text ?? c);
      const h = rowH(cells, false);
      if (doc.y + h > H - M.b) { doc.addPage(); header(); }
      drawRow(cells, { tones: r.map((c) => c.tone) });
    }
    doc.moveDown(0.4);
  };

  const dataTable = (b) => {
    const total = b.columns.reduce((a, c) => a + c.width, 0);
    const widths = b.columns.map((c) => (c.width / total) * CW);
    const xs = widths.map((_, i) => M.l + widths.slice(0, i).reduce((a, w) => a + w, 0));
    const pad = 3; const size = b.columns.length > 8 ? 7.5 : 8.5;
    // Une cellule = { text, x, w, align } : les libellés de groupe et de sous-total couvrent plusieurs colonnes.
    const draw = (cells, { bold = false, fill = null, color = ink, tones = [] }) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size);
      const h = Math.min(Math.max(...cells.map((c) => doc.heightOfString(clean(c.text) || ' ', { width: c.w - pad * 2 - (c.indent ?? 0) }))) + pad * 2, H - M.t - M.b - 60);
      const y = doc.y;
      if (fill) doc.rect(M.l, y, CW, h).fillColor(fill).fill();
      cells.forEach((c, i) => {
        doc.rect(c.x, y, c.w, h).lineWidth(0.4).strokeColor(PAPER.rule).stroke();
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor(tones[i] ? PAPER[tones[i]] : color).text(clean(c.text), c.x + pad + (c.indent ?? 0), y + pad, { width: c.w - pad * 2 - (c.indent ?? 0), height: h - pad, align: c.align ?? 'left', ellipsis: true });
      });
      doc.y = y + h;
    };
    const header = () => draw(b.columns.map((c, i) => ({ text: c.label, x: xs[i], w: widths[i], align: c.align })), { bold: true, fill: PAPER.head });
    const fit = (h) => { if (doc.y + h > H - M.b) { doc.addPage(); header(); return true; } return false; };
    for (const n of b.notes) { room(20); text(n, { size: 8.5, italic: true, color: PAPER.warn }); doc.moveDown(0.2); }
    if (b.empty) { text(t.noData, { italic: true, color: muted }); return; }
    room(60); header();
    for (const r of b.rows) {
      if (pages >= MAX_PAGES - 5) { text(t.pdfTruncated, { size: 8.5, italic: true, color: PAPER.warn }); break; }
      if (r.t === 'group') {
        // `fit(44)` : un en-tête de groupe ne reste jamais seul en bas de page.
        if (r.pageBreak) { doc.addPage(); header(); } else fit(44);
        draw([{ text: r.text, x: M.l, w: CW, indent: r.level * 12 }], { bold: true, color: PAPER.accent, fill: [PAPER.head, PAPER.group1, PAPER.group2][r.level] });
      } else if (r.t === 'row') {
        const cells = r.cells.map((c, i) => ({ text: c.text, x: xs[i], w: widths[i], align: b.columns[i].align }));
        doc.font('Helvetica').fontSize(size);
        fit(Math.max(...cells.map((c) => doc.heightOfString(clean(c.text) || ' ', { width: c.w - pad * 2 }))) + pad * 2);
        draw(cells, { tones: r.cells.map((c) => c.tone) });
      } else {
        const lw = widths.slice(0, r.span).reduce((a, w) => a + w, 0);
        const cells = [{ text: r.label, x: M.l, w: lw, indent: r.level * 12 }, ...r.cells.map((c, i) => ({ text: c, x: xs[r.span + i], w: widths[r.span + i], align: b.columns[r.span + i].align }))];
        doc.font('Helvetica-Bold').fontSize(size);
        fit(Math.max(...cells.map((c) => doc.heightOfString(clean(c.text) || ' ', { width: c.w - pad * 2 - (c.indent ?? 0) }))) + pad * 2);
        draw(cells, { bold: true, fill: r.t === 'total' ? PAPER.head : null });
      }
    }
    doc.moveDown(0.4);
  };

  for (const b of blocks) {
    heading(b);
    if (b.kind === 'unavailable') { room(30); const y = doc.y; doc.rect(M.l, y, CW, 24).dash(3, { space: 2 }).lineWidth(0.7).strokeColor(muted).stroke().undash(); text(b.message, { italic: true, color: muted, size: 9.5, x: M.l + 8, y: y + 7, width: CW - 16 }); doc.y = y + 30; }
    else if (b.kind === 'text') { md(b.md); if (b.ai) { room(40); const y = doc.y; text(b.ai.label, { size: 8.5, color: muted, x: M.l + 8, width: CW - 8 }); md(b.ai.md); doc.moveTo(M.l + 2, y).lineTo(M.l + 2, doc.y).lineWidth(2.5).strokeColor(PAPER.accent).stroke(); } }
    else if (b.kind === 'kpi') {
      const per = Math.min(b.items.length, meta.orientation === 'landscape' ? 5 : 3); const bw = CW / per;
      for (let i = 0; i < b.items.length; i += per) {
        room(52); const y = doc.y;
        b.items.slice(i, i + per).forEach((it, k) => { const x = M.l + k * bw; doc.rect(x + 2, y, bw - 4, 46).lineWidth(0.5).strokeColor(PAPER.rule).stroke(); text(it.value, { bold: true, size: 15, x: x + 8, y: y + 6, width: bw - 16, color: it.unavailable ? PAPER.warn : ink }); text(it.label, { size: 8, color: muted, x: x + 8, y: y + 28, width: bw - 16 }); });
        doc.y = y + 52;
      }
    } else if (b.kind === 'table') { if (b.rows.length) table(b.columns.map((c) => c.label), b.rows); else text(t.noData, { italic: true, color: muted }); if (b.note) text(b.note, { size: 8.5, color: muted, italic: true }); }
    else if (b.kind === 'data-table') dataTable(b);
    else if (b.kind === 'chart') {
      const g = b.geo; const scale = CW / g.width; const hh = g.height * scale;
      room(hh + 18 + b.legend.length * 12); const oy = doc.y; const X = (x) => M.l + x * scale; const Y = (y) => oy + y * scale;
      b.yLabels.forEach((l, i) => { const y = Y(g.yTicks[i].y); doc.moveTo(X(g.plot.x), y).lineTo(X(g.plot.x + g.plot.w), y).lineWidth(0.4).strokeColor(PAPER.rule).stroke(); text(l.text, { size: 7, color: muted, x: M.l, y: y - 3, width: g.plot.x * scale - 4, align: 'right', lineBreak: false }); });
      b.xLabels.forEach((l) => text(l.text, { size: 7, color: muted, x: X(l.x) - 30, y: oy + (g.height - 12) * scale, width: 60, align: 'center', lineBreak: false }));
      for (const l of g.lines) for (const seg of l.segments) {
        const c = PAPER.series[l.index % 6];
        if (seg.length === 1) doc.circle(X(seg[0][0]), Y(seg[0][1]), 1.4).fillColor(c).fill();
        else { doc.moveTo(X(seg[0][0]), Y(seg[0][1])); for (const p of seg.slice(1)) doc.lineTo(X(p[0]), Y(p[1])); doc.lineWidth(1.2).lineJoin('round').strokeColor(c).stroke(); }
      }
      doc.y = oy + hh + 4;
      b.legend.forEach((l, i) => { text(`• ${l.label}${l.unit ? ` (${l.unit})` : ''} - ${t.min} ${l.min} / ${t.avg} ${l.avg} / ${t.max} ${l.max} / ${t.last} ${l.last}${l.error ? ' !' : ''}`, { size: 8.5, color: PAPER.series[i % 6] }); });
      if (b.partial) text(b.partial, { size: 8.5, italic: true, color: muted });
    } else if (b.kind === 'alerts') {
      if (!b.total) text(t.none, { italic: true, color: muted });
      else { table(['Module', t.severity.warning, t.severity.error, t.severity.critical], b.groups.map((g) => [g.moduleId, String(g.counts.warning), String(g.counts.error), String(g.counts.critical)])); for (const g of b.groups) { text(g.moduleId, { bold: true, size: 9.5 }); table(['Date', 'Type', 'Sev.'], g.events.map((e) => [e.ts, e.type, { text: e.severity, tone: e.tone }])); } }
    }
  }

  // En-têtes / pieds de page (après pagination)
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    const saved = doc.page.margins.bottom; doc.page.margins.bottom = 0; // évite un saut de page en écrivant dans la marge
    text(`${meta.organization} - ${meta.title}`, { size: 8, color: muted, x: M.l, y: 28, width: CW, lineBreak: false });
    doc.moveTo(M.l, 44).lineTo(W - M.r, 44).lineWidth(0.4).strokeColor(PAPER.rule).stroke();
    if (meta.footerPagination) text(`${t.page} ${i + 1} ${t.of} ${range.count}`, { size: 8, color: muted, x: M.l, y: H - 34, width: CW, align: 'right', lineBreak: false });
    text(`${t.archive} ${meta.archiveId}`, { size: 8, color: muted, x: M.l, y: H - 34, width: CW / 2, lineBreak: false });
    doc.page.margins.bottom = saved;
  }
  doc.end();
  return doc;
}
