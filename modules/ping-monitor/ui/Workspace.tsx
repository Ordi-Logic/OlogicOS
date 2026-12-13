import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, HudPanel, InstancePicker, Sparkline, StatusDot, useAuthRole, useInstances, type WorkspaceProps } from '@ologicos/sdk';
import { statusText, useTarget } from './useTarget';

function Detail({ instanceId }: { instanceId: string }) {
  const { t, i18n } = useTranslation('mod:ping-monitor');
  const { samples, status, stats, last, error, checkNow } = useTarget(instanceId);
  const [busy, setBusy] = useState(false);
  const canAct = useAuthRole(['admin', 'operator']);
  const stat = (label: string, v: string) => <div><p className="hud-label">{label}</p><p className="text-lg tabular-nums">{v}</p></div>;
  const ms = (v: number | null) => (v === null ? '—' : `${v} ${t('unit.ms')}`);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <StatusDot status={status} />
        {canAct && <Button variant="primary" disabled={busy} onClick={() => { setBusy(true); void checkNow().finally(() => setBusy(false)); }}>{t('checkNow')}</Button>}
      </div>
      {error && <p role="alert" className="text-sm text-hud-danger">{t('loadError')}</p>}
      <HudPanel title={t('chart.latency')}>
        <Sparkline values={samples.map((s) => (s.ok ? s.latencyMs : null))} min={0} height={96} label={t('chart.latency')} className={statusText[status]} />
        <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {stat(t('stats.uptime'), stats.uptimePct === null ? '—' : `${stats.uptimePct} %`)}
          {stat(t('stats.avg'), ms(stats.avgMs))}
          {stat(t('stats.p95'), ms(stats.p95Ms))}
          {stat(t('stats.max'), ms(stats.maxMs))}
        </div>
      </HudPanel>
      <HudPanel title={t('history')}>
        {samples.length === 0 ? <p className="text-sm text-hud-muted">{t('noSamples')}</p> : (
          <table className="w-full text-left text-xs">
            <thead><tr className="hud-label"><th className="py-1 font-normal">{t('col.time')}</th><th className="font-normal">{t('col.result')}</th><th className="text-right font-normal">{t('col.latency')}</th></tr></thead>
            <tbody>
              {[...samples].reverse().slice(0, 15).map((s) => (
                <tr key={s.ts} className="border-t border-hud-border/50">
                  <td className="py-1 text-hud-muted">{new Date(s.ts).toLocaleTimeString(i18n.language)}</td>
                  <td className={s.ok ? 'text-hud-ok' : 'text-hud-danger'}>{s.ok ? t('result.up') : t(`errors.${s.error ?? 'error'}`, { defaultValue: s.error ?? '' })}</td>
                  <td className="text-right tabular-nums">{s.latencyMs === null ? '—' : ms(s.latencyMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {last && <p className="mt-2 text-xs text-hud-muted">{t('lastCheck', { time: new Date(last.ts).toLocaleString(i18n.language) })}</p>}
      </HudPanel>
    </div>
  );
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:ping-monitor');
  const { data = [] } = useInstances('ping-monitor');
  const [id, setId] = useState<string | undefined>(initialInstanceId);
  const current = id ?? data[0]?.id;
  return (
    <div className="flex h-full flex-col gap-3 overflow-auto p-4 text-hud-text">
      <div className="flex items-center gap-3">
        <h2 className="text-hud-primary">{t('title')}</h2>
        <div className="w-60"><InstancePicker moduleId="ping-monitor" value={current} onChange={setId} /></div>
      </div>
      {current ? <Detail key={current} instanceId={current} /> : <p className="text-sm text-hud-muted">{t('empty')}</p>}
    </div>
  );
}
