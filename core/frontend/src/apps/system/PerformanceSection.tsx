import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { apiFetch } from '../../auth/session';
import { Button } from '../../components/ui';
import { Field, Notice, Section, errText, useSaveSettings, useSettings, type Settings } from './shared';
import { NumberInput, inRange } from './NumberInput';
import { useDraft } from './useDraft';
import { EngineTelemetry, LoadSimulator } from './PerformanceLive';

interface Health {
  enabled: boolean;
  limiter?: { maxGlobal: number; running: number; waitingGlobal: number; waitingHosts: number; lockedHosts: number };
  queue?: { moduleId: string; instance: string | null; jobId: string; state: string; queuedForMs: number }[];
  breakers?: { moduleId: string; instance: string | null; jobId: string; failures: number; nextAttemptAt: string | null }[];
  pool?: { rest: { connected: number; running: number; pending: number } | null; ssh: { sessions?: number; connected?: number; active?: number } | null } | null;
}

function LiveState() {
  const { t, i18n } = useTranslation();
  const { data } = useQuery({ queryKey: ['scheduler-health'], queryFn: () => apiFetch<Health>('/api/system/scheduler-stats'), refetchInterval: 5000 });
  if (!data) return null;
  if (!data.enabled) return <p className="mb-4 text-sm text-hud-warn">{t('system.perf.disabled')}</p>;
  const l = data.limiter!;
  const stat = (label: string, v: number | string) => <div className="rounded-md border border-hud-border p-2"><div className="hud-label">{label}</div><div className="text-lg tabular-nums">{v}</div></div>;
  return (
    <Section title={t('system.perf.live')} hint={t('system.perf.liveHint')}>
      <div className="grid grid-cols-4 gap-2">
        {stat(t('system.perf.running'), `${l.running}/${l.maxGlobal}`)}{stat(t('system.perf.waiting'), l.waitingGlobal + l.waitingHosts)}
        {stat(t('system.perf.rest'), data.pool?.rest ? `${data.pool.rest.running}/${data.pool.rest.connected}` : '—')}{stat(t('system.perf.breakers'), data.breakers?.length ?? 0)}
      </div>
      {!!data.queue?.length && (
        <ul className="text-xs">{data.queue.slice(0, 8).map((q, i) => <li key={i} className="flex justify-between border-t border-hud-border/60 py-1"><span>{q.moduleId} · {q.instance ?? '—'} · {q.jobId}</span><span className="text-hud-muted">{t(`system.perf.state.${q.state}`, { defaultValue: q.state })}</span></li>)}</ul>
      )}
      {!!data.breakers?.length && (
        <div>
          <h4 className="hud-label mb-1">{t('system.perf.breakersTitle')}</h4>
          <ul className="text-xs">{data.breakers.map((b, i) => <li key={i} className="flex justify-between border-t border-hud-border/60 py-1 text-hud-warn"><span>{b.moduleId} · {b.instance ?? '—'} · {b.jobId} ({t('system.perf.failures', { count: b.failures })})</span><span>{b.nextAttemptAt ? new Date(b.nextAttemptAt).toLocaleTimeString(i18n.language) : ''}</span></li>)}</ul>
        </div>
      )}
    </Section>
  );
}

export default function PerformanceSection() {
  const { t } = useTranslation();
  const { data } = useSettings();
  const save = useSaveSettings();
  const s = useDraft<Settings['scheduler']>(data?.settings.scheduler);
  if (!data || !s.draft) return <p className="text-sm text-hud-muted">{t('common.loading')}</p>;
  const d = s.draft;
  const valid = inRange(d.maxConcurrentJobs, 1, 64) && inRange(d.defaultRequestTimeoutMs, 1000, 120000) && inRange(d.jobTimeoutMs, 1000, 600000) && inRange(d.breakerFailures, 1, 20) && (['ssh', 'snmp', 'http', 'db'] as const).every((k) => inRange(d.protocolLimits[k], 1, 64));
  return (
    <div>
      <EngineTelemetry />
      <LiveState />
      <LoadSimulator />
      <form onSubmit={(e) => { e.preventDefault(); const diff = s.diff(); if (valid && Object.keys(diff).length) save.mutate({ scheduler: diff }); }}>
        <Section title={t('system.perf.tuning')} hint={t('system.perf.tuningHint')}>
          <div className="grid grid-cols-3 gap-3">
            <Field label={t('system.perf.maxJobs')}><NumberInput label={t('system.perf.maxJobs')} value={d.maxConcurrentJobs} min={1} max={64} onChange={(v) => s.set('maxConcurrentJobs', v)} /></Field>
            <Field label={t('system.perf.requestTimeout')}><NumberInput label={t('system.perf.requestTimeout')} value={d.defaultRequestTimeoutMs} min={1000} max={120000} step={500} onChange={(v) => s.set('defaultRequestTimeoutMs', v)} /></Field>
            <Field label={t('system.perf.jobTimeout')}><NumberInput label={t('system.perf.jobTimeout')} value={d.jobTimeoutMs} min={1000} max={600000} step={1000} onChange={(v) => s.set('jobTimeoutMs', v)} /></Field>
          </div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={d.breakerEnabled} onChange={(e) => s.set('breakerEnabled', e.target.checked)} className="accent-[var(--hud-accent)]" />{t('system.perf.breakerEnabled')}</label>
          <Field label={t('system.perf.breakerFailures')} hint={t('system.perf.breakerHint')}><NumberInput label={t('system.perf.breakerFailures')} value={d.breakerFailures} min={1} max={20} onChange={(v) => s.set('breakerFailures', v)} /></Field>
          <h4 className="hud-label">{t('system.perf.protocolLimits')}</h4>
          <div className="grid grid-cols-4 gap-3">
            {(['ssh', 'snmp', 'http', 'db'] as const).map((k) => (
              <Field key={k} label={t(`system.perf.proto.${k}`)}><NumberInput label={t(`system.perf.proto.${k}`)} value={d.protocolLimits[k]} min={1} max={64} onChange={(v) => s.set('protocolLimits', { ...d.protocolLimits, [k]: v })} /></Field>
            ))}
          </div>
        </Section>
        <div className="flex items-center justify-end gap-3">
          {save.isError && <Notice kind="error">{errText(t, save.error)}</Notice>}
          {save.isSuccess && <Notice kind="ok">{t('system.perf.applied')}</Notice>}
          <Button type="submit" variant="primary" disabled={!valid || save.isPending}>{t('common.save')}</Button>
        </div>
      </form>
    </div>
  );
}
