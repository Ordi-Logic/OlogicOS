import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, apiFetch } from '@ologicos/sdk';
import Triggers from './Triggers';
import { base, fmtDate, fmtDuration, jobText, useAction, type Job, type Snapshot } from '../useBackup';

function LogViewer({ instanceId, job, onClose }: { instanceId: string; job: Job; onClose: () => void }) {
  const { t } = useTranslation('mod:backup-monitor');
  const [lines, setLines] = useState<string[] | null>(null);
  const { run, busy, error } = useAction();
  const load = () => run(async () => {
    const q = new URLSearchParams({ upid: job.jobId, ...(job.node ? { node: job.node } : {}) });
    const r = await apiFetch<{ lines: string[] }>(`${base(instanceId)}/jobs/log?${q}`);
    setLines(r.lines);
  });
  const hasLog = job.jobId.startsWith('UPID:');
  return (
    <div className="rounded border border-hud-danger bg-hud-surface p-3" data-testid="backup-log">
      <div className="mb-2 flex items-center justify-between"><h4 className="text-hud-danger">{t('jobs.errorDetail')}</h4><Button onClick={onClose}>{t('close')}</Button></div>
      <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words text-xs">{job.error ?? t('jobs.noError')}</pre>
      {hasLog && <div className="mt-2"><Button disabled={busy} onClick={() => void load()}>{t('jobs.fullLog')}</Button></div>}
      {error && <p role="alert" className="mt-1 text-xs text-hud-danger">{t(`errors.${error}`, { defaultValue: error })}</p>}
      {lines && <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs text-hud-muted">{lines.join('\n') || t('none')}</pre>}
    </div>
  );
}

export default function Jobs({ instanceId, snapshot, canAct, providerType }: { instanceId: string; snapshot: Snapshot; canAct: boolean; providerType: string }) {
  const { t, i18n } = useTranslation('mod:backup-monitor');
  const [onlyFailed, setOnlyFailed] = useState(false);
  const [open, setOpen] = useState<Job | null>(null);
  const jobs = snapshot.jobs.filter((j) => !onlyFailed || j.status === 'failed');
  return (
    <div className="flex flex-col gap-3">
      {canAct && <Triggers instanceId={instanceId} snapshot={snapshot} providerType={providerType} />}
      <div className="flex gap-2">
        {[false, true].map((v) => (
          <button key={String(v)} type="button" aria-pressed={onlyFailed === v} onClick={() => setOnlyFailed(v)}
            className={`rounded border px-2 py-0.5 text-xs ${onlyFailed === v ? 'border-hud-accent text-hud-primary' : 'border-hud-border text-hud-muted'}`}>{t(v ? 'jobs.failedOnly' : 'jobs.all')}</button>))}
      </div>
      {open && <LogViewer instanceId={instanceId} job={open} onClose={() => setOpen(null)} />}
      {jobs.length === 0 ? <p className="text-sm text-hud-muted">{t('none')}</p> : (
        <table className="w-full text-left text-sm" data-testid="backup-jobs">
          <thead className="text-xs text-hud-muted"><tr><th className="py-1">{t('jobs.date')}</th><th>{t('jobs.kind')}</th><th>{t('jobs.target')}</th><th>{t('jobs.status')}</th><th>{t('jobs.duration')}</th><th /></tr></thead>
          <tbody>
            {jobs.map((j) => (
              <tr key={j.jobId} className="border-t border-hud-border/50">
                <td className="py-1.5 tabular-nums">{fmtDate(j.startedAt, i18n.language)}</td>
                <td>{t(`jobs.kinds.${j.kind}`, { defaultValue: j.kind })}</td>
                <td className="max-w-48 truncate">{j.assetId ?? j.store ?? '—'}</td>
                <td className={jobText[j.status]}>{t(`jobs.statuses.${j.status}`)}</td>
                <td className="tabular-nums">{fmtDuration(j.durationSec, t)}</td>
                <td className="text-right">{(j.status === 'failed' || j.status === 'warning') && <Button onClick={() => setOpen(j)}>{t('jobs.details')}</Button>}</td>
              </tr>))}
          </tbody>
        </table>)}
    </div>
  );
}
