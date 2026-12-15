// Page de test PDF minimale, écrite à la main (aucune dépendance, aucun import inter-modules). ASCII uniquement (Helvetica standard).
const esc = (s) => String(s).replace(/[^\x20-\x7e]/g, '?').replace(/([()\\])/g, '\\$1');

export function buildTestPage({ name = 'Printer', host = '', model = '', mediaSize = 'iso_a4_210x297mm', at = new Date() } = {}) {
  const [w, h] = mediaSize === 'na_letter_8.5x11in' ? [612, 792] : [595, 842];
  const lines = [
    ['F2', 22, 'OlogicOS - Test page / Page de test'],
    ['F1', 12, `Printer / Imprimante : ${name}`],
    ['F1', 12, `Host / Hote : ${host}`],
    ['F1', 12, `Model / Modele : ${model || '-'}`],
    ['F1', 12, `Date : ${at.toISOString().slice(0, 19).replace('T', ' ')} UTC`],
    ['F1', 11, 'If you can read this page, printing from OlogicOS works.'],
    ['F1', 11, 'Si vous lisez cette page, l\'impression depuis OlogicOS fonctionne.'],
  ];
  let y = h - 90; let content = '';
  for (const [font, size, text] of lines) { content += `BT /${font} ${size} Tf 56 ${y} Td (${esc(text)}) Tj ET\n`; y -= size + 16; }
  // Cadre + repères de niveaux de gris (vérifie les marges et le rendu)
  content += `0.5 w 40 40 ${w - 80} ${h - 80} re S\n`;
  for (let i = 0; i < 5; i++) content += `${(i / 4).toFixed(2)} g ${56 + i * 60} ${y - 40} 50 30 re f\n`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`,
  ];
  let out = '%PDF-1.4\n'; const offsets = [];
  objs.forEach((o, i) => { offsets.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
