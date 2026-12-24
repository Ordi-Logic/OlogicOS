import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button, useOpenInstanceEditor, useAuthRole } from '@ologicos/sdk';
import { errCode, text, useActions, useDeployment } from './api';
import { Alert, useErrText, useT } from './common';

const SAFE_URL = /^https?:\/\//;
/** État détaillé d'un déploiement : étape, journal, puis accès, coffre, étape manuelle ou nettoyage. */
export function Progress({ id, onClose }: { id: string; onClose: () => void }) {
  const { t, i18n } = useT(); const errText = useErrText();
  const qc = useQueryClient();
  const { data: d, isError, error } = useDeployment(id);
  const { cleanup } = useActions();
  const admin = useAuthRole(['admin']); const edit = useOpenInstanceEditor();
  useEffect(() => { if (d?.instanceId) void qc.invalidateQueries({ queryKey: ['instances'] }); }, [d?.instanceId, qc]);
  if (isError) return <Alert>{errText(errCode(error))}</Alert>;
  if (!d) return <p className="text-sm text-hud-muted">{t('loading')}</p>;
  const done = d.status === 'completed'; const failed = d.status === 'failed';
  return (
    <div className="flex flex-col gap-3">
      <p data-testid="deploy-state" aria-live="polite" className={`text-sm ${done ? 'text-hud-ok' : failed ? 'text-hud-danger' : 'text-hud-primary'}`}>
        {failed ? t('progress.failed', { error: errText(d.code) }) : done ? t(d.instanceId ? (d.manual ? 'progress.doneDraft' : 'progress.doneInstance') : 'progress.doneUnmanaged') : t('progress.running', { step: t(`steps.${d.step}`, { defaultValue: d.step }), pct: d.percent })}
      </p>
      {!done && !failed && <div className="h-1.5 overflow-hidden rounded bg-hud-border/50" role="progressbar" aria-label={t('progress.title')} aria-valuenow={d.percent} aria-valuemin={0} aria-valuemax={100}><div className="h-full bg-hud-accent transition-all" style={{ width: `${d.percent}%` }} /></div>}
      {done && d.access && <p className="text-sm">{t('progress.access')} {SAFE_URL.test(d.access) ? <a className="text-hud-primary underline" href={d.access} target="_blank" rel="noreferrer noopener">{d.access}</a> : <span className="font-mono">{d.access}</span>}</p>}
      {done && d.vault.length > 0 && <p className="text-sm">{t('progress.vault', { list: d.vault.map((v) => v.label).join(', ') })}</p>}
      {done && d.warning && <Alert tone="warn">{t(`warnings.${d.warning}`, { defaultValue: d.warning })}</Alert>}
      {done && d.manual && <Alert tone="warn">{text(d.manual, i18n.language)}</Alert>}
      {!!d.log?.length && <pre data-testid="deploy-log" className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-md border border-hud-border bg-hud-bg/40 p-2 text-xs">{d.log.join('\n')}</pre>}
      {cleanup.isError && <Alert>{errText(errCode(cleanup.error))}</Alert>}
      <div className="flex justify-end gap-2">
        {failed && d.cleanable && <Button disabled={cleanup.isPending} onClick={() => cleanup.mutate(d.id)}>{t('progress.cleanup')}</Button>}
        {done && admin && d.instanceId && d.moduleId && <Button variant="primary" onClick={() => { edit(d.moduleId!, d.instanceId!); onClose(); }}>{t('progress.openInstance')}</Button>}
        <Button onClick={onClose}>{t('close')}</Button>
      </div>
    </div>
  );
}
