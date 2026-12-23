import { useTranslation } from 'react-i18next';
import { StatusDot, useInstances, useOpenWorkspace, type WidgetProps } from '@ologicos/sdk';
import { fmtBytes, MODULE, useOverview } from './api';

function Single({ instanceId }: { instanceId: string }) {
  const { t } = useTranslation('mod:nodejs-pm2');
  const { data: instances = [] } = useInstances(MODULE);
  const inst = instances.find((i) => i.id === instanceId);
  const open = useOpenWorkspace();
  const { data, error } = useOverview(instanceId);
  const procs = data?.processes ?? [];
  const count = (s: string) => procs.filter((p) => p.status === s).length;
  const errored = count('errored');
  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="pm-widget">
      <div className="flex items-center justify-between gap-2">
        <button type="button" className="truncate text-left text-sm font-medium text-hud-primary hover:underline" onClick={() => open(MODULE, { instanceId })}>{inst?.name ?? '—'}</button>
        <StatusDot status={error || data?.error ? 'down' : !data ? 'unknown' : errored ? 'degraded' : 'ok'} />
      </div>
      {!data ? <p className="text-sm text-hud-muted">{error ? t('widget.offline') : '—'}</p> : (
        <>
          <div className="flex gap-3 text-sm">
            <span className="text-hud-ok">{t('widget.online', { count: count('online') })}</span>
            <span className="text-hud-warn">{t('widget.stopped', { count: count('stopped') })}</span>
            <span className={errored ? 'text-hud-danger' : 'text-hud-muted'}>{t('widget.errored', { count: errored })}</span>
          </div>
          <p className="text-xs text-hud-muted">{t('widget.usage', { cpu: Math.round(procs.reduce((n, p) => n + p.cpu, 0)), memory: fmtBytes(procs.reduce((n, p) => n + p.memory, 0)) })}</p>
          <ul className="min-h-0 overflow-auto text-xs">{data.apps.map((a) => <li key={a.name} className="flex justify-between"><span className="truncate">{a.name}</span><span className="text-hud-muted">{a.version ?? ''}</span></li>)}</ul>
        </>)}
    </div>
  );
}

export default function Widget({ instanceId }: WidgetProps) {
  return instanceId ? <Single instanceId={instanceId} /> : null;
}
