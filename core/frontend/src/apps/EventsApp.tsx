import { Fragment, useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { apiFetch, useAuth } from '../auth/session';
import { useEvents, useModules } from '../sdk/data';
import { tm } from '../i18n';
import { onEvent } from '../sdk/socket';
import { Button, inputClass } from '../components/ui';
import { severityClass, useDescribeEvent } from '../shell/eventText';
import type { SystemEvent } from '../types';

const FILTERS = ['', 'info', 'warning', 'error', 'critical'] as const;

function EventDetails({ event }: { event: SystemEvent }) {
  const { t } = useTranslation();
  const { rawOutput, ...fields } = event.payload ?? {};
  const rows = Object.entries(fields).filter(([, v]) => v !== null && v !== '');
  return (
    <div className="space-y-2 rounded border border-hud-border/60 p-2 text-xs" data-testid="event-details">
      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-0.5">
        <dt className="text-hud-muted">{t('events.technicalType')}</dt><dd className="break-all font-mono">{event.type}</dd>
        {rows.map(([k, v]) => (
          <Fragment key={k}><dt className="text-hud-muted">{k}</dt><dd className="break-all font-mono">{typeof v === 'object' ? JSON.stringify(v) : String(v)}</dd></Fragment>
        ))}
      </dl>
      {typeof rawOutput === 'string' && rawOutput && <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded border border-hud-border bg-hud-surface p-2 font-mono">{rawOutput}</pre>}
    </div>
  );
}

export default function EventsApp() {
  const { t, i18n } = useTranslation();
  const describe = useDescribeEvent();
  const [open, setOpen] = useState<string | null>(null);
  const qc = useQueryClient();
  const canAck = useAuth((s) => s.user?.role === 'admin' || s.user?.role === 'operator');
  const [severity, setSeverity] = useState('');
  const [moduleId, setModuleId] = useState('');
  const [limit, setLimit] = useState(100);
  const { data: modules = [] } = useModules();
  const { data = [], isLoading, isError, refetch } = useEvents(severity, moduleId, limit);

  // Un nouvel événement persistant arrive en temps réel : on recharge la liste.
  useEffect(() => onEvent(() => void qc.invalidateQueries({ queryKey: ['events'] })), [qc]);

  const ack = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/events/${id}/ack`, { method: 'POST' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['events'] }),
  });

  return (
    <div className="flex h-full min-h-0 flex-col p-4">
      <div className="mb-3 flex items-center gap-2">
        <label htmlFor="events-filter" className="hud-label">{t('events.filter')}</label>
        <select id="events-filter" className={`${inputClass} !w-40`} value={severity} onChange={(e) => setSeverity(e.target.value)}>
          {FILTERS.map((f) => <option key={f} value={f}>{f ? t(`events.severity.${f}`) : t('events.all')}</option>)}
        </select>
        <label htmlFor="events-module" className="hud-label ml-3">{t('events.module')}</label>
        <select id="events-module" className={`${inputClass} !w-48`} value={moduleId} onChange={(e) => { setModuleId(e.target.value); setLimit(100); }}>
          <option value="">{t('events.all')}</option>
          {modules.map((m) => <option key={m.id} value={m.id}>{tm(m.id, m.manifest?.name, m.id)}</option>)}
        </select>
      </div>
      {isLoading ? <p className="text-sm text-hud-muted">{t('common.loading')}</p>
        : isError ? <div role="alert" className="text-sm text-hud-danger">{t('common.error')} <Button onClick={() => void refetch()}>{t('common.retry')}</Button></div>
        : data.length === 0 ? <p className="text-sm text-hud-muted">{t('events.empty')}</p>
        : (
          <div className="min-h-0 overflow-auto">
            <table className="w-full text-sm">
              <thead><tr className="hud-label text-left"><th className="py-1.5 pr-2 font-normal">{t('events.time')}</th><th className="px-2 font-normal">{t('events.filter')}</th><th className="px-2 font-normal">{t('events.type')}</th><th className="w-28" /></tr></thead>
              <tbody>
                {data.map((e) => (
                  <Fragment key={e.id}>
                  <tr className="border-t border-hud-border/60 align-top">
                    <td className="whitespace-nowrap py-2 pr-2 text-xs text-hud-muted">{new Date(e.ts).toLocaleString(i18n.language)}</td>
                    <td className="px-2"><span className={`rounded px-1.5 py-0.5 text-xs ${severityClass(e.severity).bg} ${severityClass(e.severity).text}`}>{t(`events.severity.${e.severity}`)}</span></td>
                    <td className="px-2 break-words">
                      {describe(e)}
                      <button type="button" className="ml-2 text-xs text-hud-muted underline decoration-dotted hover:text-hud-primary" aria-expanded={open === e.id} onClick={() => setOpen(open === e.id ? null : e.id)}>{t('events.details')}</button>
                    </td>
                    <td className="text-right">
                      {e.ack ? <span className="text-xs text-hud-muted">{t('events.acked')}</span>
                        : canAck && e._id && <Button className="!px-2 !py-0.5 text-xs" onClick={() => ack.mutate(e._id!)}>{t('events.ack')}</Button>}
                    </td>
                  </tr>
                  {open === e.id && <tr><td colSpan={4} className="pb-2"><EventDetails event={e} /></td></tr>}
                  </Fragment>
                ))}
              </tbody>
            </table>
            {data.length >= limit && limit < 200 && <div className="mt-3 text-center"><Button onClick={() => setLimit(200)}>{t('events.more')}</Button></div>}
          </div>
        )}
    </div>
  );
}
