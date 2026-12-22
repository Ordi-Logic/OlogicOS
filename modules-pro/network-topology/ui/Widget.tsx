import { useTranslation } from 'react-i18next';
import { Button, StatusDot, useInstances, useOpenWorkspace, type WidgetProps } from '@ologicos/sdk';
import { useTopology } from './useTopology';

const GROUPS: { id: string; roles: string[] }[] = [
  { id: 'routers', roles: ['gateway'] }, { id: 'switches', roles: ['switch'] }, { id: 'aps', roles: ['wifi-ap'] },
  { id: 'servers', roles: ['hypervisor', 'storage', 'server'] }, { id: 'vms', roles: ['vm', 'lxc'] },
];
const NONE = { vlan: null, hide: [] as string[], hideWifi: false };

/** Aperçu synthétique : radar (anneaux ∝ niveau), compteurs par catégorie, liens actifs/coupés, PoE total. */
export default function Widget({ instanceId, compact = false }: WidgetProps) {
  const { t } = useTranslation('mod:network-topology');
  const open = useOpenWorkspace();
  const { data: instances = [] } = useInstances('network-topology');
  const { graph, loading } = useTopology(instanceId, NONE);
  const instance = instances.find((i) => i.id === instanceId);
  const s = graph?.summary;
  const count = (roles: string[]) => roles.reduce((a, r) => a + (s?.roles[r] ?? 0), 0);
  // points du radar : un par nœud, anneau = niveau, angle réparti
  const dots = (graph?.nodes ?? []).slice(0, 120).map((n, i, arr) => {
    const ring = Math.min(n.level ?? 4, 4); const a = (2 * Math.PI * i) / Math.max(arr.length, 1);
    return { key: n.key, x: 50 + Math.cos(a) * ring * 10, y: 50 + Math.sin(a) * ring * 10, status: n.status };
  });
  const fill = (st: string) => (st === 'down' ? 'fill-hud-danger' : st === 'degraded' ? 'fill-hud-warn' : 'fill-hud-accent');
  return (
    <div className={`flex h-full flex-col gap-2 ${compact ? 'p-2 text-xs' : 'p-3 text-sm'} text-hud-text`} data-testid="topo-widget">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate font-medium">{t('widget.title')}</span>
        {instance && <StatusDot status={instance.status} label={!compact} />}
      </div>
      {loading && !s ? <p className="text-hud-muted">{t('widget.loading')}</p> : !s || s.nodes === 0 ? <p className="text-hud-muted">{t('empty')}</p> : (
        <>
          <div className="flex min-h-0 flex-1 gap-3">
            <svg viewBox="0 0 100 100" className="h-full max-h-32 min-w-0 flex-1 text-hud-border" role="img" aria-label={t('widget.radar')}>
              {[10, 20, 30, 40].map((r) => <circle key={r} cx="50" cy="50" r={r} fill="none" stroke="currentColor" strokeWidth="0.4" />)}
              {dots.map((d) => <circle key={d.key} cx={d.x} cy={d.y} r="2" className={fill(d.status)} />)}
            </svg>
            <dl className="grid shrink-0 grid-cols-[auto_auto] items-baseline gap-x-3 gap-y-0.5 self-center text-xs">
              {GROUPS.map((g) => <div key={g.id} className="contents"><dt className="text-hud-muted">{t(`widget.${g.id}`)}</dt><dd className="text-right font-mono text-hud-primary">{count(g.roles)}</dd></div>)}
            </dl>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span data-testid="topo-links"><span className="text-hud-ok">{s.links.up}</span> {t('widget.linksUp')} · <span className={s.links.down ? 'text-hud-danger' : 'text-hud-muted'}>{s.links.down}</span> {t('widget.linksDown')}</span>
            <span className="text-hud-warn">⚡ {s.poeTotalW} W</span>
          </div>
        </>
      )}
      <Button onClick={() => open('network-topology', { instanceId, w: 1100, h: 720 })} data-testid="topo-open">{t('widget.open')}</Button>
    </div>
  );
}
