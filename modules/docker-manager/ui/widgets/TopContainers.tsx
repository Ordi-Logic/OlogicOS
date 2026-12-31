import { useTranslation } from 'react-i18next';
import { Meter, StatusDot } from '@ologicos/sdk';
import { fmtBytes, fmtPct, useDocker } from '../useDocker';

export type TopKind = 'cpu' | 'mem';

/** Conteneurs les plus gourmands : 10 lignes, 5 en mode liste. CPU en % d'un cœur (comme `docker stats`). */
export function TopContainers({ instanceId, kind, compact }: { instanceId: string; kind: TopKind; compact?: boolean }) {
  const { t } = useTranslation('mod:docker-manager');
  const { snapshot: s, status } = useDocker(instanceId);
  const key = kind === 'cpu' ? 'cpuPct' : 'memUsed';
  const rows = (s?.containers ?? [])
    .filter((c) => c.state === 'running' && c[key] !== null)
    .sort((a, b) => b[key]! - a[key]!)
    .slice(0, compact ? 5 : 10);
  const cpus = s?.engine?.cpus || 1;
  return (
    <div className="flex h-full flex-col gap-1.5 p-3" data-testid={`dm-top-${kind}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="hud-label truncate">{t(`widgetVariants.top-${kind}`)}</span>
        <StatusDot status={status} label={false} />
      </div>
      {rows.length === 0 ? <p className="text-sm text-hud-muted">{t('widget.noData')}</p> : (
        <ul className="min-h-0 flex-1 overflow-auto">
          {rows.map((c) => (
            <li key={c.id} className="py-0.5">
              <Meter label={c.name} value={kind === 'cpu' ? Math.min(100, c.cpuPct! / cpus) : c.memPct} display={kind === 'cpu' ? fmtPct(c.cpuPct) : fmtBytes(c.memUsed)} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
