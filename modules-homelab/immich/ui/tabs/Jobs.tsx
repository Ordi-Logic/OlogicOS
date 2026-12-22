import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@ologicos/sdk';
import ConfirmDialog from '../components/ConfirmDialog';
import { base, errText, send, useAction, type Job, type Snapshot } from '../useImmich';

type Cmd = 'start' | 'pause' | 'resume' | 'empty' | 'clear-failed';

export default function Jobs({ instanceId, jobs, canAct, onSnapshot }: { instanceId: string; jobs: Job[]; canAct: boolean; onSnapshot: (s: Snapshot) => void }) {
  const { t } = useTranslation('mod:immich');
  const { run, busy, error } = useAction();
  const [confirm, setConfirm] = useState<{ name: string; command: Cmd } | null>(null);
  const exec = async (name: string, command: Cmd) => {
    const r = await run(() => send<{ snapshot?: Snapshot }>('POST', `${base(instanceId)}/jobs/${encodeURIComponent(name)}`, { command }));
    setConfirm(null);
    if (r?.snapshot) onSnapshot(r.snapshot);
  };
  return (
    <div className="flex flex-col gap-2">
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      <table className="w-full text-left text-sm">
        <thead className="text-hud-muted"><tr><th className="py-1">{t('jobs.name')}</th><th>{t('jobs.active')}</th><th>{t('jobs.waiting')}</th><th>{t('jobs.failed')}</th><th>{t('jobs.state')}</th>{canAct && <th>{t('actions')}</th>}</tr></thead>
        <tbody>
          {jobs.map((j) => (
            <tr key={j.name} className="border-t border-hud-border tabular-nums" data-testid={`immich-job-${j.name}`}>
              <td className="py-1">{t(`jobs.names.${j.name}`, { defaultValue: j.name })}</td><td>{j.active}</td><td>{j.waiting}</td>
              <td className={j.failed > 0 ? 'text-hud-warn' : ''}>{j.failed}</td>
              <td className={j.isPaused ? 'text-hud-warn' : j.isActive ? 'text-hud-ok' : 'text-hud-muted'}>{j.isPaused ? t('jobs.paused') : j.isActive ? t('jobs.running') : t('jobs.idle')}</td>
              {canAct && (
                <td className="flex flex-wrap gap-1 py-1">
                  <Button disabled={busy} onClick={() => void exec(j.name, j.isPaused ? 'resume' : 'pause')}>{j.isPaused ? t('jobs.resume') : t('jobs.pause')}</Button>
                  <Button disabled={busy} onClick={() => void exec(j.name, 'start')}>{t('jobs.start')}</Button>
                  <Button disabled={busy} onClick={() => setConfirm({ name: j.name, command: j.failed > 0 ? 'clear-failed' : 'empty' })}>{j.failed > 0 ? t('jobs.clearFailed') : t('jobs.empty')}</Button>
                </td>)}
            </tr>))}
        </tbody>
      </table>
      {confirm && <ConfirmDialog title={t('jobs.confirmTitle')} warning={t('jobs.confirmWarning', { name: confirm.name })} confirmLabel={t('confirm')} busy={busy} onCancel={() => setConfirm(null)} onConfirm={() => void exec(confirm.name, confirm.command)} />}
    </div>
  );
}
