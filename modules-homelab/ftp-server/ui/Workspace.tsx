import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, InstancePicker, Sparkline, StatusDot, inputClass, useAuthRole, useInstances, useOpenInstanceCreator } from '@ologicos/sdk';
import { base, errCode, fmtBytes, usePolled, type AuthLog, type ServerStatus, type Stats } from './api';

type Tab = 'status' | 'traffic' | 'log';
const RANGES = ['1h', '24h', '7d', '30d'] as const;

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return <div className="flex justify-between gap-3 border-t border-hud-border/50 py-1 text-sm first:border-0"><dt className="text-hud-muted">{k}</dt><dd className="min-w-0 truncate text-right">{children}</dd></div>;
}

function Status({ id }: { id: string }) {
  const { t } = useTranslation('mod:ftp-server');
  const { data: st, error, reload } = usePolled<ServerStatus>(`${base}/instances/${id}/status`, 8_000);
  const [msg, setMsg] = useState<string | null>(null);
  const apply = async () => { setMsg(null); try { await apiFetch(`${base}/instances/${id}/apply`, { method: 'POST', json: {} }); await reload(); } catch (e) { setMsg(t(`errors.${errCode(e)}`, { defaultValue: errCode(e) })); } };
  const regen = async () => { setMsg(null); try { await apiFetch(`${base}/instances/${id}/self-signed`, { method: 'POST', json: {} }); await reload(); } catch (e) { setMsg(t(`errors.${errCode(e)}`, { defaultValue: errCode(e) })); } };
  if (error) return <p className="p-3 text-sm text-hud-danger" role="alert">{t(`errors.${error}`, { defaultValue: error })}</p>;
  if (!st) return <p className="p-3 text-sm text-hud-muted">…</p>;
  return (
    <div className="flex flex-col gap-3 p-3" data-testid="ftp-status">
      <div className="flex items-center gap-3"><StatusDot status={st.state} />{st.issues.length > 0 && <span className="text-sm text-hud-warn">{st.issues.map((i) => t(`errors.${i}`, { defaultValue: i })).join(' · ')}</span>}</div>
      <dl>
        <Row k={t('status.address')}>{`ftp://${st.publicHost ?? t('status.host')}:${st.port ?? ''}`}{st.node ? ` (${t('status.satellite')})` : ''}</Row>
        <Row k={t('status.portLabel')}><span className={st.listening ? 'text-hud-ok' : 'text-hud-danger'}>{st.port} · {st.listening ? t('status.listening') : t(`errors.${st.listenCode ?? 'BIND_FAILED'}`, { defaultValue: st.listenCode ?? '' })}</span></Row>
        <Row k={t('status.auth')}>{st.authMode ? t(`module.options.authMode.${st.authMode}`) : '—'}</Row>
        <Row k={t('status.tls')}>{st.tlsMode ? t(`module.options.tlsMode.${st.tlsMode}`) : '—'}{st.tlsMode && st.tlsMode !== 'off' && st.tlsSource === 'selfsigned' ? ` · ${t('status.selfSigned')}` : ''}{st.certNotAfter ? ` · ${t('status.certUntil', { date: new Date(st.certNotAfter).toLocaleDateString() })}` : ''}</Row>
        <Row k={t('status.passive')}>{st.passiveRange ? `${st.passiveRange[0]}–${st.passiveRange[1]} · ${t('status.passiveActive', { count: st.passiveActive })}` : '—'}</Row>
        <Row k={t('status.connections')}>{st.connections}</Row>
      </dl>
      <div><h4 className="hud-label mb-1">{t('status.mounts')}</h4>
        <ul className="text-sm">{st.mounts.map((m) => (
          <li key={m.name} className="flex justify-between gap-2 border-t border-hud-border/50 py-1 first:border-0">
            <span>{m.name}{m.userFolder ? ` · ${t('status.userFolder')}` : ''}</span>
            <span className={m.state === 'ok' ? 'text-hud-muted' : 'text-hud-warn'}>{t(`module.options.access.${m.access}`)}{m.state !== 'ok' && ` · ${t(`errors.SOURCE_${m.state}`, { defaultValue: m.state })}`}</span>
          </li>
        ))}</ul>
      </div>
      <div><Button onClick={() => void apply()}>{t('actions.apply')}</Button>{st.tlsSource === 'selfsigned' && st.tlsMode !== 'off' && <Button className="ml-2" onClick={() => void regen()} data-testid="ftp-regen-cert">{t('actions.regenerateCert')}</Button>}</div>
      {msg && <p className="text-sm text-hud-danger" role="alert">{msg}</p>}
    </div>
  );
}

function Traffic({ id }: { id: string }) {
  const { t } = useTranslation('mod:ftp-server');
  const [range, setRange] = useState<(typeof RANGES)[number]>('24h');
  const { data: s, error } = usePolled<Stats>(`${base}/instances/${id}/stats?range=${range}`, 20_000);
  const T = s?.totals;
  const kpi = (label: string, v: string | number) => <div className="rounded-md border border-hud-border p-2"><p className="text-xs text-hud-muted">{label}</p><p className="text-lg tabular-nums">{v}</p></div>;
  return (
    <div className="flex flex-col gap-3 p-3" data-testid="ftp-traffic">
      <select className={`${inputClass} w-40`} value={range} aria-label={t('traffic.range')} onChange={(e) => setRange(e.target.value as typeof range)}>{RANGES.map((r) => <option key={r} value={r}>{t(`traffic.ranges.${r}`)}</option>)}</select>
      {error && <p className="text-sm text-hud-danger" role="alert">{t(`errors.${error}`, { defaultValue: error })}</p>}
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        {kpi(t('traffic.connections'), T?.connections ?? 0)}{kpi(t('traffic.peak'), T?.peak ?? 0)}{kpi(t('traffic.read'), fmtBytes(T?.readBytes ?? 0))}{kpi(t('traffic.written'), fmtBytes(T?.writeBytes ?? 0))}
        {kpi(t('traffic.authOk'), T?.authOk ?? 0)}{kpi(t('traffic.authFail'), T?.authFail ?? 0)}{kpi(t('traffic.guest'), T?.guest ?? 0)}{kpi(t('traffic.ops'), T?.ops ?? 0)}
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <div><h4 className="hud-label mb-1">{t('chart.connections')}</h4><Sparkline values={(s?.series ?? []).map((x) => x.connections)} min={0} label={t('chart.connections')} className="text-hud-primary" height={64} /></div>
        <div><h4 className="hud-label mb-1">{t('chart.transfer')}</h4><Sparkline values={(s?.series ?? []).map((x) => x.readBytes + x.writeBytes)} min={0} label={t('chart.transfer')} className="text-hud-ok" height={64} /></div>
      </div>
    </div>
  );
}

function Log({ id }: { id: string }) {
  const { t } = useTranslation('mod:ftp-server');
  const { data, error } = usePolled<{ logs: AuthLog[] }>(`${base}/instances/${id}/logs?limit=100`, 5_000);
  return (
    <div className="flex min-h-0 flex-col gap-2 p-3" data-testid="ftp-log">
      {error && <p className="text-sm text-hud-danger" role="alert">{t(`errors.${error}`, { defaultValue: error })}</p>}
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full text-xs"><thead><tr className="text-left text-hud-muted"><th>{t('log.time')}</th><th>IP</th><th>{t('log.user')}</th><th>{t('log.result')}</th><th>{t('log.reason')}</th></tr></thead>
          <tbody>{(data?.logs ?? []).map((l, i) => (
            <tr key={i} className="border-t border-hud-border/40"><td className="whitespace-nowrap">{new Date(l.ts).toLocaleString()}</td><td>{l.ip ?? ''}</td><td>{l.user ?? (l.guest ? t('log.guest') : '')}</td>
              <td className={l.ok ? 'text-hud-ok' : 'text-hud-danger'}>{l.ok ? t('log.ok') : l.locked ? t('log.locked') : t('log.refused')}</td>
              <td className="text-hud-muted">{!l.ok && l.reason ? t(`log.reasons.${l.reason}`, { defaultValue: l.reason }) : ''}</td></tr>
          ))}</tbody></table>
        {data && data.logs.length === 0 && <p className="p-2 text-sm text-hud-muted">{t('log.empty')}</p>}
      </div>
    </div>
  );
}

export default function Workspace({ initialInstanceId }: { initialInstanceId?: string }) {
  const { t } = useTranslation('mod:ftp-server');
  const { data: instances = [] } = useInstances('ftp-server');
  const canAdd = useAuthRole(['admin', 'operator']);
  const openCreator = useOpenInstanceCreator();
  const [picked, setPicked] = useState(initialInstanceId ?? '');
  const [tab, setTab] = useState<Tab>('status');
  const id = picked || instances[0]?.id || '';
  const tabs: Tab[] = ['status', 'traffic', 'log'];
  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-4 text-hud-text">
      <div className="flex items-center gap-3">
        <h2 className="text-hud-primary">{t('title')}</h2>
        <div className="w-60"><InstancePicker moduleId="ftp-server" value={id} onChange={(v) => setPicked(v ?? '')} /></div>
      </div>
      {!id ? <div className="flex flex-col items-start gap-3 p-3"><p className="text-sm text-hud-muted">{t('empty')}</p>{canAdd && <Button variant="primary" onClick={() => openCreator('ftp-server')} data-testid="ftp-add-instance">{t('addInstance')}</Button>}</div> : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div role="tablist" className="flex gap-1 border-b border-hud-border px-2">
            {tabs.map((k) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted'}`} onClick={() => setTab(k)}>{t(`tabs.${k}`)}</button>)}
          </div>
          <div className="min-h-0 flex-1 overflow-auto" role="tabpanel">
            {tab === 'status' && <Status id={id} />}{tab === 'traffic' && <Traffic id={id} />}{tab === 'log' && <Log id={id} />}
          </div>
        </div>
      )}
    </div>
  );
}
