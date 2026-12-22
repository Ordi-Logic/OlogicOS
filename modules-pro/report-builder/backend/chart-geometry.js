// Géométrie neutre d'un graphique multi-séries : calculée UNE fois, émise en SVG (HTML/UI) et en primitives PDF.
export const SERIES_COUNT = 6;

function niceTicks(lo, hi, count = 4) {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { min: 0, max: 1, ticks: [0, 1] };
  if (lo === hi) { lo -= 1; hi += 1; }
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const min = Math.floor(lo / step) * step; const max = Math.ceil(hi / step) * step;
  const ticks = []; for (let v = min; v <= max + step / 2; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return { min, max, ticks };
}

/**
 * chartGeometry({ times, series }, { width, height, pad }) →
 *   { width, height, plot:{x,y,w,h}, yTicks:[{v,y}], xTicks:[{t,x}], lines:[{index,label,unit,segments:[[ [x,y],… ]]}] }
 * Les trous (null) coupent la ligne en segments.
 */
export function chartGeometry(data, { width = 640, height = 220, pad = { l: 44, r: 10, t: 10, b: 22 } } = {}) {
  const plot = { x: pad.l, y: pad.t, w: width - pad.l - pad.r, h: height - pad.t - pad.b };
  const vals = data.series.flatMap((s) => s.points).filter((v) => v !== null);
  const { min, max, ticks } = niceTicks(vals.length ? Math.min(...vals) : 0, vals.length ? Math.max(...vals) : 1);
  const n = data.times.length;
  const X = (i) => plot.x + (n <= 1 ? plot.w / 2 : (i / (n - 1)) * plot.w);
  const Y = (v) => plot.y + plot.h - ((v - min) / (max - min || 1)) * plot.h;
  const lines = data.series.map((s, index) => {
    const segments = []; let cur = [];
    s.points.forEach((v, i) => { if (v === null) { if (cur.length) segments.push(cur); cur = []; } else cur.push([round(X(i)), round(Y(v))]); });
    if (cur.length) segments.push(cur);
    return { index, label: s.label, unit: s.unit, segments, error: s.error };
  });
  const xTickIdx = n <= 1 ? [0] : [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(f * (n - 1)));
  return {
    width, height, plot,
    yTicks: ticks.map((v) => ({ v, y: round(Y(v)) })),
    xTicks: [...new Set(xTickIdx)].map((i) => ({ t: data.times[i], x: round(X(i)) })),
    lines,
  };
}
const round = (x) => Math.round(x * 10) / 10;

export const fmtNumber = (v, lang = 'fr') => (v === null || v === undefined ? '—' : new Intl.NumberFormat(lang === 'en' ? 'en-US' : 'fr-FR', { maximumFractionDigits: Math.abs(v) >= 100 ? 0 : 1 }).format(v));
