import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError } from '../auth/session';
import { Button, Modal, StatusDot } from '../components/ui';
import type { Instance } from '../types';

interface Job {
  id: string; jobId: string; enabled: boolean;
  lastRunAt?: string | null; nextRunAt?: string | null; lastError?: string | null; consecutiveFailures?: number;
}
interface RunResult { status: string; error: string | null }

/** Pourquoi une instance est dans cet état, et relance immédiate de ses vérifications. */
export function InstanceHealthDialog({ instance, canRetry, onClose }: { instance: Instance; canRetry: boolean; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const jobs = useQuery({
    queryKey: ['jobs', instance.id],
    queryFn: () => apiFetch<Job[]>(`/api/jobs?instanceId=${encodeURIComponent(instance.id)}`),
    refetchInterval: 5000,
  });
  const retry = useMutation({
    mutationFn: (id: string) => apiFetch<RunResult>(`/api/jobs/${id}/run`, { method: 'POST' }),
    onSettled: () => { void qc.invalidateQueries({ queryKey: ['jobs', instance.id] }); void qc.invalidateQueries({ queryKey: ['instances'] }); },
  });
  const when = (d?: string | null) => (d ? new Date(d).toLocaleString(i18n.language) : t('common.never'));
  // Code connu : libellé traduit ; sinon le texte tel que le serveur l'a enregistré.
  const label = (raw: string) => t(`instances.health.reasons.${raw.toLowerCase()}`, { defaultValue: raw });
  const failed = retry.error ? (retry.error instanceof ApiError && retry.error.status === 409 ? 'running' : 'retryError') : null;
  const row = (name: string, value: string | number) => <><dt className="text-hud-muted">{name}</dt><dd className="break-words">{value}</dd></>;

  return (
    <Modal title={t('instances.health.title', { name: instance.name })} onClose={onClose}>
      <div className="flex flex-col gap-3 text-sm">
        <p className="flex flex-wrap items-center gap-3">
          <StatusDot status={instance.status} />
          <span className="text-xs text-hud-muted">{t('instances.lastSeen')} : {when(instance.lastSeenAt)}</span>
        </p>
        {!instance.enabled && <p className="text-hud-warn">{t('instances.health.disabled')}</p>}
        {retry.data?.status === 'skipped' && <p role="status" className="text-hud-warn">{t('instances.health.paused')}</p>}
        {failed && <p role="alert" className="text-hud-danger">{t(`instances.health.${failed}`)}</p>}
        {jobs.isError && <p role="alert" className="text-hud-danger">{t('instances.health.loadError')}</p>}
        {jobs.isPending && <p className="text-hud-muted">{t('common.loading')}</p>}
        {jobs.data?.length === 0 && instance.enabled && <p className="text-hud-muted">{t('instances.health.noJobs')}</p>}
        {jobs.data?.map((j) => {
          const reason = j.lastError ? label(j.lastError) : instance.status === 'down' && j.consecutiveFailures ? t('instances.health.unspecified') : null;
          return (
            <section key={j.id} className="rounded-md border border-hud-border p-2">
              <h3 className="hud-label mb-1">{j.jobId}</h3>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
                {reason && <><dt className="text-hud-muted">{t('instances.health.reason')}</dt><dd className="break-words text-hud-danger">{reason}</dd></>}
                {row(t('instances.health.lastRun'), when(j.lastRunAt))}
                {row(t('instances.health.failures'), j.consecutiveFailures ?? 0)}
                {instance.enabled && j.enabled && row(t('instances.health.nextRun'), when(j.nextRunAt))}
              </dl>
              {canRetry && instance.enabled && (
                <div className="mt-2 flex justify-end"><Button disabled={retry.isPending} onClick={() => retry.mutate(j.id)}>{t('instances.health.retry')}</Button></div>
              )}
            </section>
          );
        })}
      </div>
    </Modal>
  );
}
