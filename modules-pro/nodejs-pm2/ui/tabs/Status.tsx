import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, Sparkline } from '@ologicos/sdk';
import { base, errCode, errText, fmtBytes, fmtUptime, type Overview } from '../api';

const TONE: Record<string, string> = { online: 'text-hud-ok', errored: 'text-hud-danger', stopped: 'text-hud-warn' };

export default function Status({ instanceId, data, canAct, onChanged, onSelect }: { instanceId: string; data: Overview; canAct: boolean; onChanged: () => void; onSelect: (app: string) => void }) {
  const { t } = useTranslation('mod:nodejs-pm2');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const apps = new Set(data.apps.map((a) => a.name));
  const idle = data.apps.filter((a) => !data.processes.some((p) => p.name === a.name));

  const act = async (name: string, action: string, extra: object = {}) => {
    setBusy(true); setErr(null);
    try { await apiFetch(`${base(instanceId)}/processes/control`, { method: 'POST', json: { name, action, ...extra } }); }
    catch (e) { setErr(errCode(e)); }
    setBusy(false); onChanged();
  };
  const remove = (name: string) => { if (window.prompt(t('status.confirmDelete', { name })) === name) void act(name, 'delete', { confirm: name }); };
  const button = (name: string, action: string) => <Button className="px-2 py-0.5 text-xs" disabled={!canAct || busy} onClick={() => void act(name, action)}>{t(`actions.${action}`)}</Button>;

  return (
    <div className="flex flex-col gap-3">
      {err && <p role="alert" className="text-sm text-hud-danger">{errText(t, err)}</p>}
      {data.history.length > 1 && (
        <div className="grid grid-cols-2 gap-3">
          <div><span className="hud-label">{t('status.cpu')}</span><Sparkline label={t('status.cpu')} values={data.history.map((h) => h.cpu)} min={0} /></div>
          <div><span className="hud-label">{t('status.memory')}</span><Sparkline label={t('status.memory')} values={data.history.map((h) => h.memory)} min={0} /></div>
        </div>)}
      {!data.processes.length && !idle.length ? <p className="text-sm text-hud-muted">{t('status.none')}</p> : (
        <table className="w-full text-sm" data-testid="pm-processes">
          <thead><tr className="text-left text-xs text-hud-muted">
            {['name', 'state', 'mode', 'pid', 'cpu', 'memory', 'uptime', 'restarts', 'port', 'node', 'version'].map((k) => <th key={k} className="px-1 font-normal">{t(`status.${k}`)}</th>)}<th /></tr></thead>
          <tbody>
            {data.processes.map((p) => {
              const app = data.apps.find((a) => a.name === p.name);
              return (
                <tr key={p.pmId} className="border-t border-hud-border">
                  <td className="px-1 py-1">{apps.has(p.name) ? <button type="button" className="text-hud-primary hover:underline" onClick={() => onSelect(p.name)}>{p.name}</button> : <span>{p.name} <span className="text-xs text-hud-muted">({t('status.external')})</span></span>}</td>
                  <td className={`px-1 ${TONE[p.status] ?? 'text-hud-muted'}`}>{p.status}</td>
                  <td className="px-1">{p.mode}</td><td className="px-1 tabular-nums">{p.pid ?? '—'}</td>
                  <td className="px-1 tabular-nums">{p.cpu} %</td><td className="px-1 tabular-nums">{fmtBytes(p.memory)}</td><td className="px-1">{p.status === 'online' ? fmtUptime(p.uptime) : '—'}</td>
                  <td className="px-1 tabular-nums">{p.restarts}{p.unstableRestarts ? ` (${p.unstableRestarts})` : ''}</td><td className="px-1">{p.port ?? '—'}</td><td className="px-1">{p.nodeVersion ?? '—'}</td>
                  <td className="px-1">{app?.version ?? '—'}</td>
                  <td className="whitespace-nowrap px-1 text-right">{button(p.name, p.status === 'online' ? 'stop' : 'start')} {button(p.name, 'restart')} {button(p.name, 'reload')}</td>
                </tr>);
            })}
            {idle.map((a) => (
              <tr key={a.name} className="border-t border-hud-border">
                <td className="px-1 py-1"><button type="button" className="text-hud-primary hover:underline" onClick={() => onSelect(a.name)}>{a.name}</button></td>
                <td className="px-1 text-hud-muted" colSpan={10}>{t('status.notStarted')}</td>
                <td className="px-1 text-right">{button(a.name, 'start')}</td>
              </tr>))}
          </tbody>
        </table>)}
      {canAct && data.apps.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-sm"><span className="hud-label">{t('status.deleteApp')}</span>
          {data.apps.map((a) => <Button key={a.name} variant="danger" className="px-2 py-0.5 text-xs" disabled={busy} onClick={() => remove(a.name)}>{a.name}</Button>)}</div>)}
    </div>
  );
}
