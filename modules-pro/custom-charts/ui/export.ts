import type { BoardResponse, QueryResult } from './types';

const download = (name: string, blob: Blob) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

const cell = (v: string | number | null) => {
  if (v === null) return '';
  const s = String(v);
  // Neutralise l'injection de formule tableur (=, +, -, @) dans les libellés.
  const safe = typeof v === 'string' && /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",;\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** CSV : une colonne par série (libellé + unité), une ligne par bucket. */
export function toCsv(board: BoardResponse['board'], r: QueryResult): string {
  const cols = board.charts.flatMap((c) => c.series.map((s, i) => ({ head: `${c.title.en || c.title.fr} / ${s.label}${s.unit ? ` (${s.unit})` : ''}`, pts: r.charts.find((x) => x.id === c.id)?.series[i]?.points ?? [] })));
  const lines = [['time', ...cols.map((c) => c.head)].map(cell).join(',')];
  r.times.forEach((t, i) => lines.push([new Date(t).toISOString(), ...cols.map((c) => c.pts[i] ?? null)].map(cell).join(',')));
  return lines.join('\n');
}

export const downloadCsv = (name: string, board: BoardResponse['board'], r: QueryResult) => download(`${name}.csv`, new Blob([toCsv(board, r)], { type: 'text/csv;charset=utf-8' }));

/** PNG : chaque <svg> du conteneur est rasterisé (variables CSS du thème résolues) et empilé verticalement. */
export async function downloadPng(name: string, root: HTMLElement): Promise<void> {
  const cs = getComputedStyle(root);
  const resolve = (src: string) => src.replace(/var\((--[\w-]+)\)/g, (_m, v: string) => cs.getPropertyValue(v).trim() || cs.color);
  const svgs = [...root.querySelectorAll('svg[role="img"]')] as SVGSVGElement[];
  if (!svgs.length) return;
  const bg = cs.getPropertyValue('--hud-bg').trim() || 'transparent';
  const fg = cs.getPropertyValue('--hud-muted').trim() || cs.color;
  const imgs = await Promise.all(svgs.map((svg) => new Promise<{ img: HTMLImageElement; w: number; h: number }>((ok, ko) => {
    const box = svg.getBoundingClientRect();
    const w = Math.max(1, Math.round(box.width)); const h = Math.max(1, Math.round(box.height));
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', String(w)); clone.setAttribute('height', String(h));
    const markup = resolve(new XMLSerializer().serializeToString(clone)).replace(/<text /g, `<text fill="${fg}" `);
    const img = new Image();
    img.onload = () => ok({ img, w, h });
    img.onerror = () => ko(new Error('png'));
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
  })));
  const W = Math.max(...imgs.map((i) => i.w));
  const canvas = document.createElement('canvas');
  const scale = 2;
  canvas.width = W * scale; canvas.height = imgs.reduce((a, i) => a + i.h + 8, 8) * scale;
  const g = canvas.getContext('2d');
  if (!g) return;
  g.scale(scale, scale);
  g.fillStyle = bg; g.fillRect(0, 0, W, canvas.height / scale);
  let y = 8;
  for (const i of imgs) { g.drawImage(i.img, 0, y, i.w, i.h); y += i.h + 8; }
  await new Promise<void>((ok) => canvas.toBlob((b) => { if (b) download(`${name}.png`, b); ok(); }, 'image/png'));
}
