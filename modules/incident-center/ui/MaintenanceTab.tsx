import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass, useAuthRole, useModules } from '@ologicos/sdk';
import { FailureView } from './FailureView';
import { B, del, post, toFailure, useLoad, type Failure, type Maintenance } from './api';

const DAYS = [0, 1, 2, 3, 4, 5, 6];
const stateTone = (s: Maintenance['state']) => (s === 'active' ? 'text-hud-warn' : s === 'scheduled' ? 'text-hud-primary' : 'text-hud-muted');

/** Maintenances actives / planifiées / récurrentes : création, suppression. */
export default function MaintenanceTab() {
  const { t, i18n } = useTranslation('mod:incident-center');
  const canAct = useAuthRole(['admin', 'operator']);
  const { data: modules } = useModules();
  const { data: list = [], reload } = useLoad<Maintenance[]>(`${B}/maintenances`);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [name, setName] = useState(''); const [reason, setReason] = useState(''); const [moduleId, setModuleId] = useState('');
  const [kind, setKind] = useState<'once' | 'recurring'>('once');
  const [start, setStart] = useState(''); const [end, setEnd] = useState('');
  const [days, setDays] = useState<number[]>([1]); const [startTime, setStartTime] = useState('22:00'); const [durationMin, setDurationMin] = useState(120);
  const when = (d: string | null) => (d ? new Date(d).toLocaleString(i18n.language) : '—');

  const create = async () => {
    setFailure(null);
    try {
      await post('/maintenances', {
        name, reason, kind, ...(moduleId ? { target: { moduleId } } : {}),
        ...(kind === 'once' ? { start: new Date(start).toISOString(), end: new Date(end).toISOString() } : { recurrence: { daysOfWeek: days, startTime, durationMin } }),
      });
      setName(''); setReason(''); await reload();
    } catch (e) { setFailure(toFailure(e)); }
  };
  const remove = async (id: string) => { try { await del(`/maintenances/${id}`); await reload(); } catch (e) { setFailure(toFailure(e)); } };

  return (
    <div className="flex flex-col gap-4 text-sm">
      {failure && <FailureView f={failure} />}
      <ul className="flex flex-col gap-2">
        {list.length === 0 && <li className="text-hud-muted">{t('maintenance.empty')}</li>}
        {list.map((m) => (
          <li key={m.id} className="flex flex-wrap items-center gap-3 rounded border border-hud-border bg-hud-surface p-2" data-testid="maintenance-row">
            <span className={`font-medium ${stateTone(m.state)}`}>{t(`maintenance.state.${m.state}`)}</span>
            <span className="min-w-0 flex-1 truncate">{m.name}{m.reason ? ` — ${m.reason}` : ''}</span>
            <span className="text-hud-muted">{[m.target.moduleId, m.target.instanceId, m.target.entityId].filter(Boolean).join(' / ') || t('maintenance.everything')}</span>
            <span className="text-hud-muted">{m.state === 'active' ? t('maintenance.until', { date: when(m.activeUntil) }) : m.kind === 'once' ? `${when(m.start ?? null)} → ${when(m.end ?? null)}` : t('maintenance.recurringLabel', { days: m.recurrence?.daysOfWeek.map((d) => t(`maintenance.day.${d}`)).join(' '), time: m.recurrence?.startTime, min: m.recurrence?.durationMin })}</span>
            {canAct && <Button onClick={() => void remove(m.id)}>{t('actions.delete')}</Button>}
          </li>
        ))}
      </ul>
      {canAct && (
        <fieldset className="flex flex-wrap items-end gap-3 rounded border border-hud-border p-3">
          <legend className="hud-label px-1">{t('maintenance.new')}</legend>
          <label className="flex flex-col gap-1">{t('maintenance.name')}<input className={inputClass} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></label>
          <label className="flex flex-col gap-1">{t('maintenance.reason')}<input className={inputClass} value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} /></label>
          <label className="flex flex-col gap-1">{t('maintenance.moduleId')}
            <select className={inputClass} value={moduleId} onChange={(e) => setModuleId(e.target.value)}>
              <option value="">{t('maintenance.everything')}</option>
              {(modules ?? []).filter((m) => m.status === 'loaded').map((m) => <option key={m.id} value={m.id}>{m.id}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1">{t('maintenance.kind')}
            <select className={inputClass} value={kind} onChange={(e) => setKind(e.target.value as 'once' | 'recurring')}>
              <option value="once">{t('maintenance.once')}</option><option value="recurring">{t('maintenance.recurring')}</option>
            </select>
          </label>
          {kind === 'once' ? (
            <>
              <label className="flex flex-col gap-1">{t('maintenance.start')}<input type="datetime-local" className={inputClass} value={start} onChange={(e) => setStart(e.target.value)} /></label>
              <label className="flex flex-col gap-1">{t('maintenance.end')}<input type="datetime-local" className={inputClass} value={end} onChange={(e) => setEnd(e.target.value)} /></label>
            </>
          ) : (
            <>
              <div role="group" aria-label={t('maintenance.days')} className="flex gap-1">
                {DAYS.map((d) => (
                  <button key={d} type="button" aria-pressed={days.includes(d)} onClick={() => setDays(days.includes(d) ? days.filter((x) => x !== d) : [...days, d])}
                    className={`rounded border px-2 py-1 ${days.includes(d) ? 'border-hud-accent text-hud-primary' : 'border-hud-border text-hud-muted'}`}>{t(`maintenance.day.${d}`)}</button>
                ))}
              </div>
              <label className="flex flex-col gap-1">{t('maintenance.startTime')}<input type="time" className={inputClass} value={startTime} onChange={(e) => setStartTime(e.target.value)} /></label>
              <label className="flex flex-col gap-1">{t('maintenance.durationMin')}<input type="number" min={1} max={1440} className={inputClass} value={durationMin} onChange={(e) => setDurationMin(Number(e.target.value))} /></label>
            </>
          )}
          <Button variant="primary" disabled={!name.trim() || (kind === 'once' && (!start || !end))} onClick={() => void create()}>{t('actions.create')}</Button>
        </fieldset>
      )}
    </div>
  );
}
