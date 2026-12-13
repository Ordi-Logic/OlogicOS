import { useId } from 'react';

/** Courbe compacte (SVG). La couleur vient de `currentColor` : appliquez une classe de jeton (ex. `text-hud-primary`). */
export function Sparkline({ values, min, max, label, className = '', height = 36 }: {
  values: (number | null)[]; min?: number; max?: number; label: string; className?: string; height?: number;
}) {
  const id = useId();
  const nums = values.filter((v): v is number => v !== null);
  if (nums.length < 2) return <svg role="img" aria-label={label} className={`w-full ${className}`} height={height} viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" />;
  const lo = min ?? Math.min(...nums); const hi = Math.max(max ?? Math.max(...nums), lo + 1e-9);
  const step = 100 / (values.length - 1);
  const y = (v: number) => height - 2 - ((v - lo) / (hi - lo)) * (height - 4);
  let d = ''; let pen = false;
  values.forEach((v, i) => { if (v === null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${(i * step).toFixed(2)} ${y(v).toFixed(2)} `; pen = true; });
  return (
    <svg role="img" aria-label={label} className={`w-full ${className}`} height={height} viewBox={`0 0 100 ${height}`} preserveAspectRatio="none">
      <title>{label}</title>
      <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="currentColor" stopOpacity="0.35" /><stop offset="1" stopColor="currentColor" stopOpacity="0" /></linearGradient></defs>
      <path d={`${d} L100 ${height} L0 ${height} Z`} fill={`url(#${id})`} stroke="none" />
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

/** Jauge horizontale : passe en « warn » au-delà du seuil. */
export function Meter({ value, warn = 90, label, display }: { value: number | null; warn?: number; label: string; display?: string }) {
  const pct = value === null ? 0 : Math.max(0, Math.min(100, value));
  const hot = value !== null && value >= warn;
  return (
    <div>
      <div className="mb-1 flex justify-between text-xs"><span className="hud-label">{label}</span><span className={hot ? 'text-hud-warn' : 'text-hud-text'}>{display ?? (value === null ? '—' : `${value.toFixed(0)} %`)}</span></div>
      <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} className="h-1.5 overflow-hidden rounded-full bg-hud-border/60">
        <div className={`h-full rounded-full transition-[width] duration-500 ${hot ? 'bg-hud-warn' : 'bg-hud-accent'}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
