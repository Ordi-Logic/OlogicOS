// Mathématiques pures des graphiques (testables sans DOM).
export interface Extent { min: number; max: number }

export function niceStep(range: number, count: number): number {
  const raw = range / Math.max(1, count);
  const pow = 10 ** Math.floor(Math.log10(raw));
  const f = raw / pow;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * pow;
}

/** Domaine « propre » + graduations. `fixed` impose min et/ou max (axe configuré). */
export function niceScale(values: number[], fixed: { min?: number; max?: number } = {}, count = 4): { min: number; max: number; ticks: number[] } {
  let lo = fixed.min ?? (values.length ? Math.min(...values) : 0);
  let hi = fixed.max ?? (values.length ? Math.max(...values) : 1);
  if (fixed.min === undefined && lo > 0 && lo < (hi - lo) * 4) lo = 0; // ancre à zéro quand la plage le justifie
  if (hi === lo) { hi = lo + (Math.abs(lo) || 1); }
  const step = niceStep(hi - lo, count);
  const min = fixed.min ?? Math.floor(lo / step) * step;
  const max = fixed.max ?? Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let v = min; v <= max + step / 1e6 && ticks.length < 12; v += step) ticks.push(Math.round(v / step * 1e6) / 1e6 * step);
  return { min, max, ticks };
}

export const lin = (v: number, d0: number, d1: number, r0: number, r1: number) => (d1 === d0 ? (r0 + r1) / 2 : r0 + ((v - d0) / (d1 - d0)) * (r1 - r0));

/** Segments continus (une valeur null coupe la courbe). */
export function segments(pts: { x: number; y: number | null }[]): { x: number; y: number }[][] {
  const out: { x: number; y: number }[][] = [];
  let cur: { x: number; y: number }[] = [];
  for (const p of pts) {
    if (p.y === null) { if (cur.length) out.push(cur); cur = []; } else cur.push({ x: p.x, y: p.y });
  }
  if (cur.length) out.push(cur);
  return out;
}

/** Chemin SVG : droit ou lissé (Catmull-Rom → Bézier, sans dépassement vertical). */
export function pathOf(seg: { x: number; y: number }[], smooth: boolean): string {
  if (!seg.length) return '';
  const f = (n: number) => Math.round(n * 100) / 100;
  if (seg.length === 1) return `M${f(seg[0].x)} ${f(seg[0].y)}h0.01`;
  let d = `M${f(seg[0].x)} ${f(seg[0].y)}`;
  if (!smooth) { for (let i = 1; i < seg.length; i++) d += `L${f(seg[i].x)} ${f(seg[i].y)}`; return d; }
  for (let i = 0; i < seg.length - 1; i++) {
    const p0 = seg[i - 1] ?? seg[i]; const p1 = seg[i]; const p2 = seg[i + 1]; const p3 = seg[i + 2] ?? p2;
    const lo = Math.min(p1.y, p2.y); const hi = Math.max(p1.y, p2.y);
    const c1y = Math.min(hi, Math.max(lo, p1.y + (p2.y - p0.y) / 6));
    const c2y = Math.min(hi, Math.max(lo, p2.y - (p3.y - p1.y) / 6));
    d += `C${f(p1.x + (p2.x - p0.x) / 6)} ${f(c1y)} ${f(p2.x - (p3.x - p1.x) / 6)} ${f(c2y)} ${f(p2.x)} ${f(p2.y)}`;
  }
  return d;
}

/** Empile des séries (valeurs null = 0) : retourne, par série, les ordonnées cumulées. */
export function stack(series: (number | null)[][]): { base: (number | null)[]; top: (number | null)[] }[] {
  const acc: number[] = [];
  return series.map((s) => {
    const base: (number | null)[] = []; const top: (number | null)[] = [];
    s.forEach((v, i) => { const b = acc[i] ?? 0; base.push(b); top.push(v === null && b === 0 ? null : b + (v ?? 0)); acc[i] = b + (v ?? 0); });
    return { base, top };
  });
}

export function fmt(v: number | null | undefined, digits = 3): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  if (a >= 1000) return new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(v);
  if (a >= 100) return v.toFixed(0);
  return Number(v.toPrecision(digits)).toString();
}

export function fmtTime(ts: number, spanMs: number, locale?: string): string {
  const d = new Date(ts);
  return spanMs > 36 * 3_600_000
    ? d.toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    : d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
}

/** Variation en % entre la première et la dernière valeur non nulles. */
export function deltaPct(points: (number | null)[]): number | null {
  const v = points.filter((x): x is number => x !== null);
  if (v.length < 2 || v[0] === 0) return null;
  return ((v[v.length - 1] - v[0]) / Math.abs(v[0])) * 100;
}
