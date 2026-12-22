import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, HudPanel, inputClass } from '@ologicos/sdk';
import BlockingTree from '../components/BlockingTree';
import { SqlText } from '../components/SqlEditor';
import { formatSql } from '../sqlHighlight';
import { base, errText, fmtMs, post, useAction, type Blocking, type UserSession } from '../usePostgres';

const POLL_MS = 5000;
type Filter = 'active' | 'long' | 'blocked' | 'all';
const FILTERS: Filter[] = ['active', 'long', 'blocked', 'all'];
export const LONG_MS = 5000;

export const matches = (s: UserSession, f: Filter) => f === 'all' || (f === 'active' && s.state === 'active') || (f === 'long' && s.state === 'active' && (s.queryMs ?? 0) > LONG_MS) || (f === 'blocked' && s.blockedBy.length > 0);

export default function Activity({ instanceId, canAct }: { instanceId: string; canAct: boolean }) {
  const { t } = useTranslation('mod:postgres-manager');
  const [sessions, setSessions] = useState<UserSession[]>([]);
  const [blocking, setBlocking] = useState<Blocking | null>(null);
  const [loadErr, setLoadErr] = useState(false);
  const [filter, setFilter] = useState<Filter>('active');
  const [open, setOpen] = useState<number | null>(null);
  const [pending, setPending] = useState<{ pid: number; action: 'cancel' | 'terminate' } | null>(null);
  const [typed, setTyped] = useState('');
  const { run, busy, error } = useAction();

  const load = useCallback(async () => {
    try {
      const [s, b] = await Promise.all([apiFetch<{ sessions: UserSession[] }>(`${base(instanceId)}/sessions`), apiFetch<Blocking>(`${base(instanceId)}/blocking`)]);
      setSessions(s.sessions); setBlocking(b); setLoadErr(false);
    } catch { setLoadErr(true); }
  }, [instanceId]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  const shown = useMemo(() => sessions.filter((s) => matches(s, filter)), [sessions, filter]);
  const counts = useMemo(() => Object.fromEntries(FILTERS.map((f) => [f, sessions.filter((s) => matches(s, f)).length])) as Record<Filter, number>, [sessions]);

  const confirm = () => {
    if (!canAct || !pending || typed !== String(pending.pid)) return;
    const { pid, action } = pending;
    setPending(null); setTyped('');
    void run(() => post(`${base(instanceId)}/sessions/${action}`, { pid, confirm: pid })).then((r) => { if (r) void load(); });
  };

  return (
    <div className="flex flex-col gap-3" data-testid="pg-activity">
      {!canAct && <p className="text-xs text-hud-warn">{t('activity.readOnlyHint')}</p>}
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      {loadErr && <p role="alert" className="text-sm text-hud-danger">{t('loadError')}</p>}
      <HudPanel title={t('activity.blocking')}><div className="p-3"><BlockingTree heads={blocking?.heads ?? []} /></div></HudPanel>
      <HudPanel title={t('activity.sessions')} actions={(
        <div role="group" aria-label={t('activity.filters')} className="flex gap-1">
          {FILTERS.map((f) => (
            <Button key={f} type="button" aria-pressed={filter === f} variant={filter === f ? 'primary' : 'ghost'} onClick={() => setFilter(f)} data-testid={`pg-filter-${f}`}>{t(`activity.filter.${f}`)} ({counts[f]})</Button>))}
        </div>)}>
        <div className="overflow-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-hud-muted"><th className="px-3 py-1.5">PID</th><th>{t('activity.user')}</th><th>{t('activity.db')}</th><th>{t('activity.app')}</th><th>{t('activity.state')}</th><th>{t('activity.duration')}</th><th>{t('activity.wait')}</th><th /></tr></thead>
            <tbody>
              {shown.map((s) => (
                <Fragment key={s.pid}>
                  <tr className={`border-t border-hud-border/50 ${s.blockedBy.length ? 'text-hud-warn' : ''}`} data-testid="pg-session-row">
                    <td className="px-3 py-1.5 tabular-nums">{s.pid}</td><td>{s.user ?? '—'}</td><td>{s.db ?? '—'}</td><td className="max-w-40 truncate text-xs">{s.app || '—'}</td>
                    <td>{s.state ?? '—'}{s.blockedBy.length ? ` · ${t('activity.blockedBy', { pids: s.blockedBy.join(', ') })}` : ''}</td>
                    <td className={`tabular-nums ${(s.queryMs ?? 0) > LONG_MS && s.state === 'active' ? 'text-hud-warn' : ''}`}>{fmtMs(s.state === 'active' ? s.queryMs : s.stateMs, t)}</td>
                    <td className="text-xs">{s.waitType ? `${s.waitType}${s.waitEvent ? `:${s.waitEvent}` : ''}` : '—'}</td>
                    <td className="space-x-1 pr-3 text-right">
                      {s.sql && <Button type="button" onClick={() => setOpen(open === s.pid ? null : s.pid)} data-testid="pg-sql-toggle">{t('activity.sql')}</Button>}
                      {pending?.pid === s.pid ? (
                        <span className="inline-flex items-center gap-1">
                          <input className={`${inputClass} w-24`} value={typed} placeholder={String(s.pid)} aria-label={t('activity.typePid', { pid: s.pid })} onChange={(e) => setTyped(e.target.value)} data-testid="pg-confirm-input" />
                          <Button type="button" variant="danger" disabled={busy || typed !== String(s.pid)} onClick={confirm} data-testid="pg-confirm">{t(`activity.confirm.${pending.action}`)}</Button>
                          <Button type="button" onClick={() => { setPending(null); setTyped(''); }}>{t('cancel')}</Button>
                        </span>
                      ) : (
                        <>
                          <Button type="button" disabled={!canAct || busy || s.state !== 'active'} onClick={() => { setPending({ pid: s.pid, action: 'cancel' }); setTyped(''); }} data-testid="pg-cancel">{t('activity.cancelQuery')}</Button>
                          <Button type="button" variant="danger" disabled={!canAct || busy} onClick={() => { setPending({ pid: s.pid, action: 'terminate' }); setTyped(''); }} data-testid="pg-terminate">{t('activity.terminate')}</Button>
                        </>)}
                    </td>
                  </tr>
                  {open === s.pid && s.sql && <tr><td colSpan={8} className="px-3 pb-2"><div className="max-h-64 overflow-auto rounded border border-hud-border p-2" data-testid="pg-sql"><SqlText sql={formatSql(s.sql)} /></div></td></tr>}
                </Fragment>))}
              {shown.length === 0 && <tr><td colSpan={8} className="px-3 py-2 text-hud-muted">{t('activity.none')}</td></tr>}
            </tbody>
          </table>
        </div>
      </HudPanel>
    </div>
  );
}
