import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@ologicos/sdk';
import { actionUrl, errText, post, useAction, type Snapshot } from '../useBackup';
import ConfirmDialog from '../components/ConfirmDialog';

type Target = { label: string; body: Record<string, unknown> };

/** Sauvegarde immédiate : jobs planifiés PVE (vzdump) ou tâches TrueNAS (réplication / CloudSync). */
export default function Triggers({ instanceId, snapshot, providerType }: { instanceId: string; snapshot: Snapshot; providerType: string }) {
  const { t } = useTranslation('mod:backup-monitor');
  const [confirm, setConfirm] = useState<Target | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const { run, busy, error } = useAction();
  const targets: Target[] = providerType === 'pve-backup'
    ? (snapshot.pveJobs ?? []).filter((j) => j.enabled).map((j) => ({ label: `${j.id} · ${j.storage}${j.schedule ? ` · ${j.schedule}` : ''}`, body: { jobId: j.id } }))
    : snapshot.assets.filter((a) => a.taskKind && a.taskId).map((a) => ({ label: a.name, body: { kind: a.taskKind, taskId: a.taskId } }));
  if (!targets.length) return null;
  const go = async (tg: Target) => {
    const r = await run(() => post(actionUrl(instanceId, 'trigger'), tg.body));
    setConfirm(null);
    if (r) setDone(tg.label);
  };
  return (
    <section className="rounded border border-hud-border p-3" data-testid="backup-triggers">
      <h4 className="mb-2 text-hud-primary">{t('trigger.title')}</h4>
      {error && <p role="alert" className="mb-2 text-sm text-hud-danger">{t('actionError', { code: errText(t, error) })}</p>}
      {done && <p role="status" className="mb-2 text-sm text-hud-ok">{t('trigger.started', { name: done })}</p>}
      <ul className="flex flex-col gap-1">
        {targets.map((tg) => <li key={tg.label} className="flex items-center justify-between gap-2 text-sm"><span className="truncate">{tg.label}</span><Button disabled={busy} onClick={() => setConfirm(tg)}>{t('trigger.run')}</Button></li>)}
      </ul>
      {confirm && <ConfirmDialog title={t('trigger.run')} warning={t('trigger.warning', { name: confirm.label })} confirmLabel={t('trigger.run')} busy={busy} onConfirm={() => void go(confirm)} onCancel={() => setConfirm(null)} />}
    </section>
  );
}
