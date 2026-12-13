/** Barre d'occupation (jetons de thème uniquement) ; passe en « warn » / « danger » au-delà des seuils. */
export default function Bar({ pct, label, warn = 80, danger = 95 }: { pct: number | null; label: string; warn?: number; danger?: number }) {
  const v = pct === null ? 0 : Math.max(0, Math.min(100, pct));
  const tone = pct === null ? 'bg-hud-muted' : pct >= danger ? 'bg-hud-danger' : pct >= warn ? 'bg-hud-warn' : 'bg-hud-accent';
  return (
    <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v)} className="h-1.5 w-full overflow-hidden rounded-full bg-hud-border/60">
      <div className={`h-full rounded-full ${tone}`} style={{ width: `${v}%` }} />
    </div>
  );
}
