import { useTranslation } from 'react-i18next';

/** Requêtes (trait plein) et requêtes bloquées (trait distinct) ; couleurs via jetons (currentColor). */
export default function TrafficChart({ queries, blocked }: { queries: number[]; blocked: number[] }) {
  const { t } = useTranslation('mod:adguard-home');
  const H = 100; const W = 300;
  const max = Math.max(1, ...queries, ...blocked);
  const path = (vals: number[]) => {
    if (vals.length < 2) return '';
    const step = W / (vals.length - 1);
    return vals.map((v, i) => `${i ? 'L' : 'M'}${(i * step).toFixed(1)} ${(H - 2 - (v / max) * (H - 4)).toFixed(1)}`).join(' ');
  };
  if (queries.length < 2) return <p className="text-sm text-hud-muted">{t('chart.empty')}</p>;
  return (
    <div>
      <svg role="img" aria-label={t('chart.label')} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-32 w-full" data-testid="adguard-chart">
        <title>{t('chart.label')}</title>
        <path d={path(queries)} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" className="text-hud-primary" />
        <path d={path(blocked)} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeDasharray="4 3" className="text-hud-danger" />
      </svg>
      <p className="mt-1 flex gap-4 text-xs"><span className="text-hud-primary">━ {t('chart.queries')}</span><span className="text-hud-danger">╌ {t('chart.blocked')}</span><span className="ml-auto text-hud-muted">{t('chart.max', { n: max })}</span></p>
    </div>
  );
}
