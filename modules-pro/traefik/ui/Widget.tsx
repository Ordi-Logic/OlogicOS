import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, StatusDot, useInstances, type WidgetProps } from '@ologicos/sdk';
import { base, type Status } from './api';

export default function Widget({ instanceId, instanceIds, mode, compact = false }: WidgetProps) {
  const { t } = useTranslation('mod:traefik');
  const { data: instances = [] } = useInstances('traefik');
  const [status, setStatus] = useState<Status | null>(null);
  useEffect(() => {
    if (!instanceId) return undefined;
    const load = () => apiFetch<Status>(`${base(instanceId)}/status`).then(setStatus).catch(() => setStatus(null));
    void load();
    const timer = setInterval(load, 30_000);
    return () => clearInterval(timer);
  }, [instanceId]);

  if (mode === 'aggregate') {
    return <div className="border border-hud-accent bg-hud-surface p-3 text-hud-primary">{t('widget.title')} — {t('widget.aggregate')} ({instanceIds?.length ?? 0})</div>;
  }
  const instance = instances.find((i) => i.id === instanceId);
  return (
    <div className={`border border-hud-accent bg-hud-surface text-hud-primary ${compact ? 'p-2 text-xs' : 'p-3 text-sm'}`}>
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate">{instance?.name ?? t('widget.title')}</span>
        {instance && <StatusDot status={instance.status} label={!compact} />}
      </div>
      {status?.external && <p className="text-hud-muted">{status.health?.routers === undefined ? '—' : t('widget.live', { count: status.health.routers })}{status.health?.errors ? <span className="text-hud-warn"> · {t('widget.errors', { count: status.health.errors })}</span> : null}</p>}
      {status && !status.external && (status.installed
        ? <p className="text-hud-muted">{t('widget.routes', { count: status.published.length })}{status.health?.errors ? <span className="text-hud-warn"> · {t('widget.errors', { count: status.health.errors })}</span> : null}</p>
        : <p className="text-hud-muted">{t('widget.notInstalled')}</p>)}
    </div>
  );
}
