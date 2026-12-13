import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, HudPanel, inputClass } from '@ologicos/sdk';
import BlockingTree from '../components/BlockingTree';
import { SqlText } from '../components/SqlEditor';
import { formatSql } from '../sqlHighlight';
import { base, errText, fmtSec, post, useAction, type Blocking, type UserSession } from '../useMysql';

const POLL_MS = 5000;
type Filter = 'active' | 'long' | 'blocked' | 'all';
const FILTERS: Filter[] = ['active', 'long', 'blocked', 'all'];

/** `waiting` : ids de threads en attente de verrou InnoDB (issus de l'arbre de blocage). */
export const matches = (s: UserSession, f: Filter, waiting: Set<number>) => f === 'all' || (f === 'active' && s.active && !s.system) || (f === 'long' && s.long) || (f === 'blocked' && waiting.has(s.id));

function collectIds(b: Blocking | null): Set<number> {
  const ids = new Set<number>();
  const walk = (n: Blocking['heads'][number], depth: number) => { if (depth > 0) ids.add(n.id); n.children.forEach((c) => walk(c, depth + 1)); };
  b?.heads.forEach((h) => walk(h, 0));
  b?.waitingOrphans.forEach((o) => ids.add(o.id));
  return ids;
}

export default function Processes({ instanceId, canAct }: { instanceId: string; canAct: boolean }) {
  const { t } = useTranslation('mod:mysql-manager');
  const [sessions, setSessions] = useState<UserSession[]>([]);
  const [blocking, setBlocking] = useState<Blocking | null>(null);
  const [loadErr, setLoadErr] = useState(false);
  const [filter, setFilter] = useState<Filter>('active');
  const [open, setOpen] = useState<number | null>(null);
  const [pending, setPending] = useState<{ id: number; action: 'cancel' | 'terminate' } | null>(null);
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

  const waiting = useMemo(() => collectIds(blocking), [blocking]);
  const shown = useMemo(() => sessions.filter((s) => matches(s, filter, waiting)), [sessions, filter, waiting]);
  const counts = useMemo(() => Object.fromEntries(FILTERS.map((f) => [f, sessions.filter((s) => matches(s, f, waiting)).length])) as Record<Filter, number>, [sessions, waiting]);

  const confirm = () => {
    if (!canAct || !pending || typed !== String(pending.id)) return;
    const { id, action } = pending;
    setPending(null); setTyped('');
    void run(() => post(`${base(instanceId)}/sessions/${action}`, { processId: id, confirm: id })).then((r) => { if (r) void load(); });
  };

  return (
    <div className="flex flex-col gap-3" data-testid="my-processes">
      {!canAct && <p className="text-xs text-hud-warn">{t('processes.readOnlyHint')}</p>}
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      {loadErr && <p role="alert" className="text-sm text-hud-danger">{t('loadError')}</p>}
      <HudPanel title={t('processes.locks')}><div className="p-3"><BlockingTree heads={blocking?.heads ?? []} orphans={blocking?.waitingOrphans ?? []} /></div></HudPanel>
      <HudPanel title={t('processes.list')} actions={(
        <div role="group" aria-label={t('processes.filters')} className="flex gap-1">
          {FILTERS.map((f) => (
            <Button key={f} type="button" aria-pressed={filter === f} variant={filter === f ? 'primary' : 'ghost'} onClick={() => setFilter(f)} data-testid={`my-filter-${f}`}>{t(`processes.filter.${f}`)} ({counts[f]})</Button>))}
        </div>)}>
        <div className="overflow-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-hud-muted"><th className="px-3 py-1.5">ID</th><th>{t('processes.user')}</th><th>{t('processes.host')}</th><th>{t('processes.db')}</th><th>{t('processes.command')}</th><th>{t('processes.time')}</th><th>{t('processes.state')}</th><th /></tr></thead>
            <tbody>
              {shown.map((s) => (
                <Fragment key={s.id}>
                  <tr className={`border-t border-hud-border/50 ${waiting.has(s.id) ? 'text-hud-warn' : ''}`} data-testid="my-process-row">
                    <td className="px-3 py-1.5 tabular-nums">{s.id}</td><td>{s.user ?? '—'}</td><td className="max-w-40 truncate text-xs">{s.host || '—'}</td><td>{s.db ?? '—'}</td>
                    <td>{s.command}</td>
                    <td className={`tabular-nums ${s.long ? 'text-hud-warn' : ''}`}>{fmtSec(s.time, t)}</td>
                    <td className="max-w-48 truncate text-xs">{s.state ?? '—'}{waiting.has(s.id) ? ` · ${t('processes.lockWait')}` : ''}</td>
                    <td className="space-x-1 pr-3 text-right">
                      {s.sql && <Button type="button" onClick={() => setOpen(open === s.id ? null : s.id)} data-testid="my-sql-toggle">{t('processes.sql')}</Button>}
                      {s.system ? <span className="text-xs text-hud-muted">{t('processes.system')}</span> : pending?.id === s.id ? (
                        <span className="inline-flex items-center gap-1">
                          <input className={`${inputClass} w-24`} value={typed} placeholder={String(s.id)} aria-label={t('processes.typeId', { id: s.id })} onChange={(e) => setTyped(e.target.value)} data-testid="my-confirm-input" />
                          <Button type="button" variant="danger" disabled={busy || typed !== String(s.id)} onClick={confirm} data-testid="my-confirm">{t(`processes.confirm.${pending.action}`)}</Button>
                          <Button type="button" onClick={() => { setPending(null); setTyped(''); }}>{t('cancel')}</Button>
                        </span>
                      ) : (
                        <>
                          <Button type="button" disabled={!canAct || busy || s.command === 'Sleep'} onClick={() => { setPending({ id: s.id, action: 'cancel' }); setTyped(''); }} data-testid="my-kill-query">{t('processes.killQuery')}</Button>
                          <Button type="button" variant="danger" disabled={!canAct || busy} onClick={() => { setPending({ id: s.id, action: 'terminate' }); setTyped(''); }} data-testid="my-kill-connection">{t('processes.killConnection')}</Button>
                        </>)}
                    </td>
                  </tr>
                  {open === s.id && s.sql && <tr><td colSpan={8} className="px-3 pb-2"><div className="max-h-64 overflow-auto rounded border border-hud-border p-2" data-testid="my-sql"><SqlText sql={formatSql(s.sql)} /></div></td></tr>}
                </Fragment>))}
              {shown.length === 0 && <tr><td colSpan={8} className="px-3 py-2 text-hud-muted">{t('processes.none')}</td></tr>}
            </tbody>
          </table>
        </div>
      </HudPanel>
    </div>
  );
}
