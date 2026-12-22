import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Icon, StatusDot, useAuthRole, useInstances, useOpenWorkspace, type WidgetProps } from '@ologicos/sdk';
import { isRisky, MODULE, startScans, useInventory, useScanProgress, useServices } from './useScanner';

function Summary({ ids, compact = false }: { ids: string[]; compact?: boolean }) {
  const { t } = useTranslation('mod:network-scanner');
  const { hosts } = useInventory(ids);
  const { running, percent, markStarted } = useScanProgress(ids);
  const { services } = useServices(ids);
  const openWorkspace = useOpenWorkspace();
  const fresh = services.filter((s) => s.status === 'unmanaged').length;
  const canAct = useAuthRole(['admin', 'operator']);
  const online = hosts.filter((h) => h.status === 'online');
  const ports = online.reduce((n, h) => n + h.openPorts.length, 0);
  const untrusted = hosts.filter((h) => !h.isTrusted && h.status === 'online').length;
  const risky = hosts.filter((h) => h.status === 'online' && isRisky(h)).length;
  const alert = untrusted > 0 || risky > 0;
  return (
    <div className="flex flex-col gap-2" data-testid="netscan-summary">
      <p className="text-2xl tabular-nums text-hud-primary" data-testid="netscan-online">{online.length}<span className="ml-1 text-sm text-hud-muted">{t('widget.online')}</span></p>
      <p className="text-sm tabular-nums text-hud-muted" data-testid="netscan-ports">{ports} {t('widget.ports')}</p>
      {fresh > 0 && (
        <div className="flex items-center justify-between gap-2 rounded border border-hud-accent px-2 py-1 shadow-hud-glow" data-testid="netscan-new-services">
          <span className="text-sm text-hud-primary"><span className="tabular-nums">{fresh}</span> {t('widget.newServices')}</span>
          <Button onClick={() => openWorkspace(MODULE, { instanceId: ids.length === 1 ? ids[0] : undefined })}>{t('widget.viewAdd')}</Button>
        </div>)}
      <div className="flex flex-wrap gap-1" aria-live="polite">
        {untrusted > 0 && <span className="inline-flex items-center gap-1 rounded border border-hud-warn px-1.5 text-xs text-hud-warn" data-testid="netscan-untrusted"><Icon name="alert" size={12} />{t('widget.untrusted', { count: untrusted })}</span>}
        {risky > 0 && <span className="inline-flex items-center gap-1 rounded border border-hud-danger px-1.5 text-xs text-hud-danger" data-testid="netscan-risky"><Icon name="alert" size={12} />{t('widget.risky', { count: risky })}</span>}
        {!alert && <span className="text-xs text-hud-ok">{t('widget.allGood')}</span>}
      </div>
      {running && <div role="progressbar" aria-label={t('scan.progress')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="h-1.5 overflow-hidden rounded bg-hud-border"><div className="h-full bg-hud-accent" style={{ width: `${percent}%` }} /></div>}
      {canAct && !compact && <Button disabled={running || ids.length === 0} onClick={() => void startScans(ids, markStarted)}>{running ? t('scan.running', { percent }) : t('scan.launch')}</Button>}
    </div>
  );
}

function Single({ instanceId }: { instanceId: string }) {
  const { data = [] } = useInstances(MODULE);
  const inst = data.find((i) => i.id === instanceId);
  const ids = useMemo(() => [instanceId], [instanceId]);
  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="netscan-widget">
      <div className="flex items-center justify-between gap-2"><span className="truncate text-sm font-medium">{inst?.name ?? '—'}</span><StatusDot status={inst?.status ?? 'unknown'} /></div>
      <Summary ids={ids} />
    </div>
  );
}

function Aggregate({ ids }: { ids?: string[] }) {
  const { t } = useTranslation('mod:network-scanner');
  const { data = [] } = useInstances(MODULE);
  const list = data.filter((i) => i.enabled && (!ids || ids.includes(i.id)));
  const key = list.map((i) => i.id);
  const stable = useMemo(() => key, [key.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="netscan-widget-aggregate">
      <p className="text-xs text-hud-muted">{t('widget.summary', { count: list.length })}</p>
      {list.length === 0 ? <p className="text-sm text-hud-muted">{t('empty')}</p> : <Summary ids={stable} />}
    </div>
  );
}

export default function Widget({ instanceId, instanceIds, mode }: WidgetProps) {
  return mode === 'single' && instanceId ? <Single instanceId={instanceId} /> : <Aggregate ids={instanceIds} />;
}
