import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, HudPanel } from '@ologicos/sdk';
import { base, enc, errText, post, useAction, type Agent, type Job, type JobHistory } from '../useSqlServer';

const POLL_MS = 10_000;
const TONE: Record<Job['status'], string> = { failed: 'text-hud-danger', succeeded: 'text-hud-ok', retry: 'text-hud-warn', canceled: 'text-hud-muted', running: 'text-hud-primary', unknown: 'text-hud-muted' };

export default function Jobs({ instanceId, canWrite, agent }: { instanceId: string; canWrite: boolean; agent: Agent | null }) {
  const { t, i18n } = useTranslation('mod:sqlserver-manager');
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loadErr, setLoadErr] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [hist, setHist] = useState<{ job: Job; rows: JobHistory[] } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { run, busy, error } = useAction();
  const unavailable = agent !== null && !agent.available;

  const load = useCallback(async () => {
    if (unavailable) return;
    try { setJobs((await apiFetch<{ jobs: Job[] }>(`${base(instanceId)}/jobs`)).jobs); setLoadErr(false); } catch { setLoadErr(true); }
  }, [instanceId, unavailable]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  const start = (j: Job) => {
    if (!canWrite) return;
    if (confirm !== j.jobId) { setConfirm(j.jobId); return; }
    setConfirm(null);
    void run(() => post(`${base(instanceId)}/jobs/start`, { jobId: j.jobId })).then((r) => { if (r) { setNotice(t('jobs.started', { name: j.name })); void load(); } });
  };
  const history = (j: Job) => void run(async () => setHist({ job: j, rows: (await apiFetch<{ history: JobHistory[] }>(`${base(instanceId)}/jobs/${enc(j.jobId)}/history`)).history }));
  const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(i18n.language) : '—');

  if (unavailable) return <p className="text-sm text-hud-muted" data-testid="mssql-agent-unavailable">{agent?.reason === 'express' ? t('jobs.express') : t('jobs.unavailable')}</p>;
  return (
    <div className="flex flex-col gap-3" data-testid="mssql-jobs">
      {!canWrite && <p className="text-xs text-hud-warn">{t('jobs.readOnlyHint')}</p>}
      {agent?.state && agent.state !== 'Running' && <p role="alert" className="text-sm text-hud-warn">{t('jobs.agentState', { state: agent.state })}</p>}
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      {notice && <p role="status" className="text-sm text-hud-ok">{notice}</p>}
      <HudPanel>
        <table className="w-full text-sm">
          <thead><tr className="text-left text-hud-muted"><th className="px-3 py-1.5">{t('jobs.name')}</th><th>{t('jobs.status')}</th><th>{t('jobs.lastRun')}</th><th>{t('jobs.duration')}</th><th /></tr></thead>
          <tbody>
            {jobs.map((j) => (
              <tr key={j.jobId} className="border-t border-hud-border/50" data-testid="mssql-job-row">
                <td className="px-3 py-1.5">{j.name}{!j.enabled && <span className="ml-1 text-xs text-hud-muted">({t('jobs.disabled')})</span>}</td>
                <td className={TONE[j.status]} data-testid="mssql-job-status">{t(`jobs.s.${j.status}`)}{j.message ? <span className="block max-w-96 truncate text-xs text-hud-muted" title={j.message}>{j.message}</span> : null}</td>
                <td className="text-xs">{when(j.lastRun)}</td><td className="tabular-nums">{j.durationSec === null ? '—' : `${j.durationSec} ${t('unit.sec')}`}</td>
                <td className="space-x-1 pr-3 text-right">
                  <Button type="button" onClick={() => history(j)} disabled={busy} data-testid="mssql-job-history">{t('jobs.history')}</Button>
                  <Button type="button" disabled={!canWrite || busy || j.status === 'running'} onClick={() => start(j)} data-testid="mssql-job-start">{confirm === j.jobId ? t('confirm') : t('jobs.start')}</Button>
                </td>
              </tr>))}
            {jobs.length === 0 && <tr><td colSpan={5} className="px-3 py-2 text-hud-muted">{loadErr ? t('loadError') : t('jobs.none')}</td></tr>}
          </tbody>
        </table>
      </HudPanel>
      {hist && (
        <HudPanel title={t('jobs.historyOf', { name: hist.job.name })} actions={<Button type="button" onClick={() => setHist(null)}>{t('close')}</Button>}>
          <table className="w-full text-sm" data-testid="mssql-job-history-table">
            <thead><tr className="text-left text-hud-muted"><th className="px-3 py-1.5">{t('jobs.when')}</th><th>{t('jobs.step')}</th><th>{t('jobs.status')}</th><th>{t('jobs.message')}</th></tr></thead>
            <tbody>
              {hist.rows.map((h) => (
                <tr key={h.id} className="border-t border-hud-border/50 align-top">
                  <td className="px-3 py-1.5 text-xs">{when(h.runAt)}</td><td>{h.stepId === 0 ? t('jobs.outcome') : `${h.stepId} · ${h.stepName}`}</td>
                  <td className={TONE[(h.status as Job['status'])] ?? 'text-hud-muted'}>{t(`jobs.s.${h.status}`, { defaultValue: h.status })}</td><td className="whitespace-pre-wrap break-words text-xs text-hud-muted">{h.message ?? '—'}</td>
                </tr>))}
              {hist.rows.length === 0 && <tr><td colSpan={4} className="px-3 py-2 text-hud-muted">{t('jobs.noHistory')}</td></tr>}
            </tbody>
          </table>
        </HudPanel>)}
    </div>
  );
}
