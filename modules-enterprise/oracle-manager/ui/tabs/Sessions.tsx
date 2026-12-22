import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, HudPanel } from '@ologicos/sdk';
import { base, errText, fmtSec, post, useAction, type Blocking, type BlockNode, type UserSession } from '../useOracle';

function Tree({ node, depth = 0 }: { node: BlockNode; depth?: number }) {
  const { t } = useTranslation('mod:oracle-manager');
  return (
    <li>
      <div className="flex flex-wrap items-baseline gap-2 text-sm" style={{ paddingLeft: depth * 16 }}>
        <span className={depth === 0 ? 'font-medium text-hud-danger' : ''}>#{node.sid}</span>
        <span className="text-hud-muted">{node.user ?? '—'}{node.program ? ` · ${node.program}` : ''}</span>
        {depth === 0 && <span className="text-xs text-hud-warn">{t('blocking.head', { count: node.blockedCount ?? 0 })}</span>}
        {node.cycle && <span className="text-xs text-hud-danger">{t('blocking.cycle')}</span>}
        {node.waitSec > 0 && <span className="text-xs text-hud-muted">{fmtSec(node.waitSec, t)}</span>}
      </div>
      {node.sql && <p className="truncate font-mono text-xs text-hud-muted" style={{ paddingLeft: depth * 16 }} title={node.sql}>{node.sql}</p>}
      {node.children.length > 0 && <ul>{node.children.map((c) => <Tree key={c.sid} node={c} depth={depth + 1} />)}</ul>}
    </li>
  );
}

export default function Sessions({ instanceId, canWrite }: { instanceId: string; canWrite: boolean }) {
  const { t } = useTranslation('mod:oracle-manager');
  const [sessions, setSessions] = useState<UserSession[]>([]);
  const [blocking, setBlocking] = useState<Blocking | null>(null);
  const [pending, setPending] = useState<number | null>(null);
  const load = useAction();
  const kill = useAction();

  const reload = useCallback(() => {
    void load.run(async () => {
      const [s, b] = await Promise.all([
        apiFetch<{ sessions: UserSession[] }>(`${base(instanceId)}/sessions`),
        apiFetch<Blocking>(`${base(instanceId)}/blocking`),
      ]);
      setSessions(s.sessions); setBlocking(b);
    });
  }, [instanceId, load.run]);
  useEffect(() => { reload(); }, [reload]);

  const doKill = (sid: number) => {
    void kill.run(() => post(`${base(instanceId)}/sessions/kill`, { sid, confirm: sid })).then((r) => { setPending(null); if (r) reload(); });
  };

  return (
    <div className="flex flex-col gap-3" data-testid="ora-sessions-tab">
      <div className="flex items-center gap-3">
        <Button onClick={reload} disabled={load.busy}>{t('refresh')}</Button>
        {!canWrite && <span className="text-xs text-hud-muted">{t('sessions.readOnlyHint')}</span>}
      </div>
      {load.error && <p role="alert" className="text-sm text-hud-danger">{errText(t, load.error)}</p>}
      {kill.error && <p role="alert" className="text-sm text-hud-danger" data-testid="ora-kill-error">{errText(t, kill.error)}</p>}
      <HudPanel title={t('blocking.title')}>
        {!blocking || blocking.count === 0 ? <p className="text-sm text-hud-ok" data-testid="ora-no-blocking">{t('blocking.none')}</p> : (
          <ul className="flex flex-col gap-2" data-testid="ora-blocking">{blocking.heads.map((h) => <Tree key={h.sid} node={h} />)}</ul>)}
      </HudPanel>
      <HudPanel title={t('sessions.title', { count: sessions.length })}>
        <table className="w-full text-xs" data-testid="ora-session-table">
          <thead><tr className="text-left text-hud-muted">{['sid', 'user', 'status', 'program', 'machine', 'event', 'wait', 'sql'].map((k) => <th key={k} className="px-2 py-1">{t(`sessions.${k}`)}</th>)}<th className="px-2 py-1" /></tr></thead>
          <tbody>
            {sessions.map((s) => (
              <tr key={`${s.sid}-${s.serial}`} className="border-t border-hud-border/50">
                <td className="px-2 py-1 tabular-nums">{s.sid}</td><td className="px-2 py-1">{s.user ?? '—'}</td>
                <td className={`px-2 py-1 ${s.status === 'ACTIVE' ? 'text-hud-ok' : 'text-hud-muted'}`}>{s.status}</td>
                <td className="max-w-40 truncate px-2 py-1" title={s.program ?? ''}>{s.program ?? '—'}</td><td className="max-w-32 truncate px-2 py-1">{s.machine ?? '—'}</td>
                <td className="max-w-40 truncate px-2 py-1" title={s.event ?? ''}>{s.event ?? '—'}</td><td className="px-2 py-1 tabular-nums">{fmtSec(s.waitSec, t)}</td>
                <td className="max-w-96 truncate px-2 py-1 font-mono" title={s.sql ?? ''}>{s.sql ?? ''}</td>
                <td className="px-2 py-1 text-right">
                  {canWrite && (pending === s.sid
                    ? <span className="flex gap-1"><Button variant="danger" disabled={kill.busy} onClick={() => doKill(s.sid)} data-testid="ora-kill-confirm">{t('sessions.confirmKill', { sid: s.sid })}</Button><Button onClick={() => setPending(null)}>{t('cancel')}</Button></span>
                    : <Button onClick={() => setPending(s.sid)} data-testid="ora-kill">{t('sessions.kill')}</Button>)}
                </td>
              </tr>))}
            {sessions.length === 0 && <tr><td colSpan={9} className="px-2 py-2 text-hud-muted">{t('sessions.empty')}</td></tr>}
          </tbody>
        </table>
      </HudPanel>
    </div>
  );
}
