import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { HudPanel, InstancePicker, Meter, Sparkline, StatusDot, useInstances, type InstanceStatus, type WorkspaceProps } from '@ologicos/sdk';
import { duration, gib, useMetrics } from './useMetrics';

type Placed = { id: string; moduleId: string; name: string; enabled: boolean; status: string; satelliteId?: string | null; placement?: { nodes: Array<string | null> } };
/** Nœuds d'exécution d'une instance : placement multi-nœuds si présent, sinon son satellite (`null` = console maître). */
const nodesOf = (i: Placed): Array<string | null> => (i.placement?.nodes?.length ? i.placement.nodes : [i.satelliteId ?? null]);

/** Instances (tous modules) exécutées sur le même nœud que l'instance de santé sélectionnée. */
function NodeInstances({ node }: { node: string | null }) {
  const { t } = useTranslation('mod:system-health');
  const { data = [] } = useInstances();
  const items = (data as Placed[]).filter((i) => nodesOf(i).includes(node)).sort((a, b) => a.moduleId.localeCompare(b.moduleId) || a.name.localeCompare(b.name));
  return (
    <HudPanel title={t('nodeInstances.title', { count: items.length })}>
      {items.length === 0 ? <p className="text-sm text-hud-muted">{t('nodeInstances.none')}</p> : (
        <ul className="grid gap-1.5 sm:grid-cols-2 xl:grid-cols-3" data-testid="sh-node-instances">
          {items.map((i) => (
            <li key={i.id} className="flex items-center gap-2 rounded border border-hud-border px-2 py-1 text-sm">
              <StatusDot status={i.enabled ? (i.status as InstanceStatus) : 'unknown'} />
              <span className="min-w-0 flex-1 truncate">{i.name}</span>
              <span className="text-xs text-hud-muted">{i.moduleId}{i.enabled ? '' : ` · ${t('nodeInstances.disabled')}`}</span>
            </li>
          ))}
        </ul>
      )}
    </HudPanel>
  );
}

function Detail({ instanceId }: { instanceId: string }) {
  const { t, i18n } = useTranslation('mod:system-health');
  const { data = [] } = useInstances('system-health');
  const self = data.find((i) => i.id === instanceId);
  const w = self?.config ?? {};
  const { metrics: m, points, status, error } = useMetrics(instanceId);
  if (error) return <p role="alert" className="text-sm text-hud-danger">{t('loadError')}</p>;
  if (!m) return <p className="text-sm text-hud-muted">{t('waiting')}</p>;
  const panel = (title: string, node: React.ReactNode, series: (number | null)[], warn: number, label: string) => (
    <HudPanel title={title}>{node}<div className="mt-2"><Sparkline values={series} min={0} max={100} label={label} className={series.at(-1) !== null && (series.at(-1) as number) >= warn ? 'text-hud-warn' : 'text-hud-primary'} /></div></HudPanel>
  );
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between"><StatusDot status={status} /><span className="text-xs text-hud-muted">{m.host} · {t('updated', { time: new Date(m.ts).toLocaleTimeString(i18n.language) })}</span></div>
      {m.breaches.length > 0 && <p role="alert" className="rounded-md border border-hud-warn/60 bg-hud-warn/10 p-2 text-sm text-hud-warn">{t('breach', { what: m.breaches.map((b) => t(b === 'mem' ? 'memory' : b)).join(', ') })}</p>}
      <div className="grid gap-4 md:grid-cols-3">
        {panel(t('cpu'), <Meter label={t('cores', { count: m.cpu.cores })} value={m.cpu.pct} warn={Number(w.cpuWarn ?? 85)} />, points.map((p) => p.cpu), Number(w.cpuWarn ?? 85), t('cpu'))}
        {panel(t('memory'), <Meter label={`${gib(m.memory.usedBytes)} / ${gib(m.memory.totalBytes)} ${t('unit.gib')}`} value={m.memory.pct} warn={Number(w.memWarn ?? 90)} />, points.map((p) => p.mem), Number(w.memWarn ?? 90), t('memory'))}
        {panel(`${t('disk')} ${m.disk.path}`, m.disk.error ? <p className="text-sm text-hud-danger">{t('diskError')}</p> : <Meter label={`${gib(m.disk.usedBytes ?? 0)} / ${gib(m.disk.totalBytes ?? 0)} ${t('unit.gib')}`} value={m.disk.pct ?? null} warn={Number(w.diskWarn ?? 90)} />, points.map((p) => p.disk), Number(w.diskWarn ?? 90), t('disk'))}
      </div>
      <HudPanel title={t('system')}>
        <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
          <div><dt className="hud-label">{t('load')}</dt><dd className="tabular-nums">{m.cpu.load.join(' / ')}</dd></div>
          <div><dt className="hud-label">{t('uptime')}</dt><dd>{duration(m.uptimeSec, t)}</dd></div>
          <div><dt className="hud-label">{t('host')}</dt><dd className="truncate">{m.host}</dd></div>
        </dl>
      </HudPanel>
      <NodeInstances node={self?.satelliteId ?? null} />
    </div>
  );
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:system-health');
  const { data = [] } = useInstances('system-health');
  const [id, setId] = useState<string | undefined>(initialInstanceId);
  const current = id ?? data[0]?.id;
  return (
    <div className="flex h-full flex-col gap-3 overflow-auto p-4 text-hud-text">
      <div className="flex items-center gap-3">
        <h2 className="text-hud-primary">{t('title')}</h2>
        <div className="w-60"><InstancePicker moduleId="system-health" value={current} onChange={setId} /></div>
      </div>
      {current ? <Detail key={current} instanceId={current} /> : <p className="text-sm text-hud-muted">{t('empty')}</p>}
    </div>
  );
}
