import { Fragment, useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, HudPanel, inputClass } from '@ologicos/sdk';
import BlockingTree from '../components/BlockingTree';
import { base, errText, fmtMs, fmtNum, post, useAction, type Blocking, type UserSession } from '../useSqlServer';

const POLL_MS = 5000;

export default function Activity({ instanceId, canWrite }: { instanceId: string; canWrite: boolean }) {
  const { t } = useTranslation('mod:sqlserver-manager');
  const [sessions, setSessions] = useState<UserSession[]>([]);
  const [blocking, setBlocking] = useState<Blocking | null>(null);
  const [loadErr, setLoadErr] = useState(false);
  const [killing, setKilling] = useState<number | null>(null);
  const [typed, setTyped] = useState('');
  const [open, setOpen] = useState<number | null>(null);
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

  const kill = (spid: number) => {
    if (!canWrite || typed !== String(spid)) return;
    setKilling(null); setTyped('');
    void run(() => post(`${base(instanceId)}/sessions/kill`, { spid, confirm: spid })).then((r) => { if (r) void load(); });
  };

  return (
    <div className="flex flex-col gap-3" data-testid="mssql-activity">
      {!canWrite && <p className="text-xs text-hud-warn">{t('activity.readOnlyHint')}</p>}
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      {loadErr && <p role="alert" className="text-sm text-hud-danger">{t('loadError')}</p>}
      <HudPanel title={t('activity.blocking')}><BlockingTree heads={blocking?.heads ?? []} /></HudPanel>
      <HudPanel title={t('activity.sessions')}>
        <table className="w-full text-sm">
          <thead><tr className="text-left text-hud-muted"><th className="px-3 py-1.5">SPID</th><th>{t('activity.login')}</th><th>{t('activity.host')}</th><th>{t('activity.app')}</th><th>{t('activity.db')}</th><th>{t('activity.status')}</th><th>{t('activity.cpu')}</th><th>{t('activity.reads')}</th><th /></tr></thead>
          <tbody>
            {sessions.map((s) => (
              <Fragment key={s.spid}>
                <tr className={`border-t border-hud-border/50 ${s.blockedBy ? 'text-hud-warn' : ''}`} data-testid="mssql-session-row">
                  <td className="px-3 py-1.5 tabular-nums">{s.spid}</td><td>{s.login ?? '—'}</td><td>{s.host ?? '—'}</td><td className="max-w-40 truncate text-xs">{s.app ?? '—'}</td><td>{s.db ?? '—'}</td>
                  <td>{s.status}{s.blockedBy ? ` · ${t('activity.blockedBy', { spid: s.blockedBy })}` : ''}</td><td className="tabular-nums">{fmtMs(s.cpuMs, t)}</td><td className="tabular-nums">{fmtNum(s.reads)}</td>
                  <td className="space-x-1 pr-3 text-right">
                    {s.sqlText && <Button type="button" onClick={() => setOpen(open === s.spid ? null : s.spid)} data-testid="mssql-sql-toggle">{t('activity.sql')}</Button>}
                    {killing === s.spid ? (
                      <span className="inline-flex items-center gap-1">
                        <input className={`${inputClass} w-20`} value={typed} placeholder={String(s.spid)} aria-label={t('activity.typeSpid', { spid: s.spid })} onChange={(e) => setTyped(e.target.value)} data-testid="mssql-kill-input" />
                        <Button type="button" variant="danger" disabled={busy || typed !== String(s.spid)} onClick={() => kill(s.spid)} data-testid="mssql-kill-confirm">{t('confirm')}</Button>
                        <Button type="button" onClick={() => { setKilling(null); setTyped(''); }}>{t('cancel')}</Button>
                      </span>
                    ) : <Button type="button" variant="danger" disabled={!canWrite || busy} onClick={() => { setKilling(s.spid); setTyped(''); }} data-testid="mssql-kill">{t('activity.kill')}</Button>}
                  </td>
                </tr>
                {open === s.spid && s.sqlText && <tr><td colSpan={9} className="px-3 pb-2"><pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all text-xs text-hud-muted" data-testid="mssql-sql">{s.sqlText}</pre></td></tr>}
              </Fragment>))}
            {sessions.length === 0 && <tr><td colSpan={9} className="px-3 py-2 text-hud-muted">{t('activity.none')}</td></tr>}
          </tbody>
        </table>
      </HudPanel>
    </div>
  );
}
