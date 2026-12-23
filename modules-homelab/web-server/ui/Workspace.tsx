import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, InstancePicker, Sparkline, StatusDot, inputClass, useAuthRole, useInstances } from '@ologicos/sdk';
import { base, errCode, fmtBytes, usePolled, type LogEntry, type SiteStatus, type Stats } from './api';

type Tab = 'status' | 'traffic' | 'log' | 'access';
const RANGES = ['1h', '24h', '7d', '30d'] as const;

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return <div className="flex justify-between gap-3 border-t border-hud-border/50 py-1 text-sm first:border-0"><dt className="text-hud-muted">{k}</dt><dd className="min-w-0 truncate text-right">{children}</dd></div>;
}

function Status({ id }: { id: string }) {
  const { t } = useTranslation('mod:web-server');
  const admin = useAuthRole(['admin']);
  const { data: st, error, reload } = usePolled<SiteStatus>(`${base}/instances/${id}/status`, 8_000);
  const [msg, setMsg] = useState<string | null>(null);
  const act = async (path: string) => { setMsg(null); try { await apiFetch(`${base}/instances/${id}/${path}`, { method: 'POST', json: {} }); await reload(); } catch (e) { setMsg(t(`errors.${errCode(e)}`, { defaultValue: errCode(e) })); } };
  if (error) return <p className="p-3 text-sm text-hud-danger" role="alert">{t(`errors.${error}`, { defaultValue: error })}</p>;
  if (!st) return <p className="p-3 text-sm text-hud-muted">…</p>;
  const url = (secure: boolean) => { const l = secure ? st.https : st.http; const h = st.hosts.find((x) => !x.startsWith('*.')); return l && h ? `${secure ? 'https' : 'http'}://${h}${l.port === (secure ? 443 : 80) ? '' : `:${l.port}`}/` : null; };
  const listen = (l: SiteStatus['http']) => (l ? <span className={l.listening ? 'text-hud-ok' : 'text-hud-danger'}>{l.port} · {l.listening ? t('status.listening') : t(`errors.${l.code ?? 'BIND_FAILED'}`, { defaultValue: l.code ?? '' })}</span> : '—');
  return (
    <div className="flex flex-col gap-3 p-3" data-testid="web-status">
      <div className="flex items-center gap-3"><StatusDot status={st.state} />{st.issues.length > 0 && <span className="text-sm text-hud-warn">{st.issues.map((i) => t(`errors.${i}`, { defaultValue: i })).join(' · ')}</span>}</div>
      <dl>
        <Row k={t('status.hosts')}>{st.hosts.join(', ') || t('site.defaultSite')}</Row>
        <Row k="HTTP">{listen(st.http)}</Row>
        <Row k="HTTPS">{listen(st.https)}</Row>
        <Row k={t('status.source')}>{st.source}{st.node ? ` (${t('status.satellite')})` : ''}</Row>
        <Row k={t('status.auth')}>{[st.auth?.basic && 'Basic', st.auth?.token && t('status.token'), st.auth?.sso && 'SSO'].filter(Boolean).join(', ') || t('status.public')}</Row>
        <Row k={t('status.cert')}>{st.certNotAfter ? `${new Date(st.certNotAfter).toLocaleDateString()} (${t('widget.cert', { days: st.tlsDays })})` : '—'}</Row>
        <Row k={t('status.connections')}>{st.connections}</Row>
      </dl>
      <div className="flex flex-wrap items-center gap-2">
        {url(false) && <a className="text-sm text-hud-primary underline" href={url(false)!} target="_blank" rel="noreferrer noopener">{url(false)}</a>}
        {url(true) && <a className="text-sm text-hud-primary underline" href={url(true)!} target="_blank" rel="noreferrer noopener">{url(true)}</a>}
      </div>
      {st.data?.enabled && (
        <section data-testid="web-status-data"><h4 className="hud-label mb-1">{t('status.data.title')}</h4>
          <dl><Row k={t('status.data.sources')}>{st.data.sources.map((d) => `${d.alias || '—'} (${t('status.data.tables', { count: d.tables })})`).join(', ') || '—'}</Row></dl>
        </section>
      )}
      {st.api?.enabled && (
        <section data-testid="web-status-api"><h4 className="hud-label mb-1">{t('status.api.title')}</h4>
          <dl>
            <Row k={t('status.api.prefix')}><code>{st.api.prefix}</code></Row>
            <Row k={t('status.api.tables')}>{st.api.tables}</Row>
            <Row k={t('status.api.rate')}>{st.api.rateLimitPerMin > 0 ? t('status.api.perMin', { count: st.api.rateLimitPerMin }) : t('status.api.noLimit')}</Row>
            <Row k={t('status.api.docs')}>{st.api.docs ? [url(true) ?? url(false)].filter(Boolean).map((u) => <a key="d" className="text-hud-primary underline" href={`${u!.replace(/\/$/, '')}${st.api!.prefix}/docs`} target="_blank" rel="noreferrer noopener">{`${st.api!.prefix}/docs`}</a>) : t('status.api.docsOff')}</Row>
          </dl>
          <ul className="mt-1 text-sm">{st.api.endpoints.map((e, i) => <li key={i} className="flex gap-2 border-t border-hud-border/50 py-0.5 first:border-0"><span className="w-16 shrink-0 font-mono text-xs text-hud-accent">{e.method}</span><span className="min-w-0 flex-1 truncate font-mono" title={e.path}>{st.api!.prefix}{e.path}</span><span className="shrink-0 text-hud-muted">{t(`settings.api.ops.${e.op}`, { defaultValue: e.op })} · {e.table}</span></li>)}
            {st.api.endpoints.length === 0 && <li className="text-hud-muted">{t('status.api.noEndpoints')}</li>}</ul>
        </section>
      )}
      <div className="flex gap-2">
        <Button onClick={() => void act('apply')}>{t('actions.apply')}</Button>
        {admin && <Button onClick={() => void act('self-signed')}>{t('actions.selfSigned')}</Button>}
      </div>
      {msg && <p className="text-sm text-hud-danger" role="alert">{msg}</p>}
    </div>
  );
}

function Traffic({ id }: { id: string }) {
  const { t } = useTranslation('mod:web-server');
  const [range, setRange] = useState<(typeof RANGES)[number]>('24h');
  const { data: s, error } = usePolled<Stats>(`${base}/instances/${id}/stats?range=${range}`, 20_000);
  const csv = () => {
    if (!s) return;
    const rows = ['time,requests,bytes,errors4xx,errors5xx,p95ms', ...s.series.map((x) => [new Date(x.t).toISOString(), x.req, x.bytes, x.errors4, x.errors5, x.p95 ?? ''].join(','))];
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([rows.join('\n')], { type: 'text/csv' })); a.download = `web-server-${range}.csv`; a.click(); URL.revokeObjectURL(a.href);
  };
  const T = s?.totals;
  const kpi = (label: string, v: string | number | null) => <div className="rounded-md border border-hud-border p-2"><p className="text-xs text-hud-muted">{label}</p><p className="text-lg tabular-nums">{v ?? '—'}</p></div>;
  const top = (title: string, rows: Stats['topFiles'] | undefined) => (
    <div className="min-w-0"><h4 className="hud-label mb-1">{title}</h4>
      <ul className="text-sm">{(rows ?? []).slice(0, 8).map((r) => <li key={r.key} className="flex justify-between gap-2 border-t border-hud-border/50 py-0.5 first:border-0"><span className="truncate" title={r.key}>{r.key}</span><span className="shrink-0 tabular-nums text-hud-muted">{r.n} · {fmtBytes(r.bytes)}</span></li>)}</ul>
    </div>
  );
  return (
    <div className="flex flex-col gap-3 p-3" data-testid="web-traffic">
      <div className="flex items-center gap-2">
        <select className={inputClass} value={range} aria-label={t('traffic.range')} onChange={(e) => setRange(e.target.value as typeof range)}>{RANGES.map((r) => <option key={r} value={r}>{t(`traffic.ranges.${r}`)}</option>)}</select>
        <Button onClick={csv} disabled={!s?.series.length}>{t('traffic.exportCsv')}</Button>
      </div>
      {error && <p className="text-sm text-hud-danger" role="alert">{t(`errors.${error}`, { defaultValue: error })}</p>}
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        {kpi(t('traffic.requests'), T?.req ?? 0)}{kpi(t('traffic.bytes'), fmtBytes(T?.bytes ?? 0))}{kpi(t('traffic.visitors'), T?.uniqueVisitors ?? 0)}{kpi(t('traffic.peak'), T?.peakConnections ?? 0)}
        {kpi('2xx', T?.classes['2'] ?? 0)}{kpi('3xx', T?.classes['3'] ?? 0)}{kpi('4xx', T?.classes['4'] ?? 0)}{kpi('5xx', T?.classes['5'] ?? 0)}
        {kpi(t('traffic.avg'), T?.avgMs !== null && T?.avgMs !== undefined ? `${T.avgMs} ms` : null)}{kpi('p50', T?.p50 !== null && T?.p50 !== undefined ? `${T.p50} ms` : null)}{kpi('p95', T?.p95 !== null && T?.p95 !== undefined ? `${T.p95} ms` : null)}{kpi('p99', T?.p99 !== null && T?.p99 !== undefined ? `${T.p99} ms` : null)}
        {kpi(t('traffic.https'), T?.https ?? 0)}{kpi(t('traffic.notModified'), T?.notModified ?? 0)}{kpi(t('traffic.authFail'), T?.authFail ?? 0)}{kpi(t('traffic.denied'), T?.denied ?? 0)}
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <div><h4 className="hud-label mb-1">{t('chart.requests')}</h4><Sparkline values={(s?.series ?? []).map((x) => x.req)} min={0} label={t('chart.requests')} className="text-hud-primary" height={64} /></div>
        <div><h4 className="hud-label mb-1">{t('chart.errors')}</h4><Sparkline values={(s?.series ?? []).map((x) => x.errors4 + x.errors5)} min={0} label={t('chart.errors')} className="text-hud-warn" height={64} /></div>
        <div><h4 className="hud-label mb-1">{t('chart.latency')}</h4><Sparkline values={(s?.series ?? []).map((x) => x.p95)} min={0} label={t('chart.latency')} className="text-hud-accent" height={64} /></div>
        <div><h4 className="hud-label mb-1">{t('chart.bytes')}</h4><Sparkline values={(s?.series ?? []).map((x) => x.bytes)} min={0} label={t('chart.bytes')} className="text-hud-ok" height={64} /></div>
      </div>
      <div className="grid gap-3 md:grid-cols-2">{top(t('traffic.topFiles'), s?.topFiles)}{top(t('traffic.topPaths'), s?.topPaths)}{s?.topIps && top(t('traffic.topIps'), s.topIps)}</div>
    </div>
  );
}

function Log({ id }: { id: string }) {
  const { t } = useTranslation('mod:web-server');
  const [status, setStatus] = useState('');
  const [path, setPath] = useState('');
  const q = new URLSearchParams({ limit: '100', ...(status ? { status } : {}), ...(path ? { path } : {}) }).toString();
  const { data, error } = usePolled<{ logs: LogEntry[] }>(`${base}/instances/${id}/logs?${q}`, 5_000);
  return (
    <div className="flex min-h-0 flex-col gap-2 p-3" data-testid="web-log">
      <div className="flex gap-2">
        <input className={inputClass} inputMode="numeric" placeholder={t('log.status')} aria-label={t('log.status')} value={status} onChange={(e) => setStatus(e.target.value.replace(/\D/g, '').slice(0, 3))} />
        <input className={inputClass} placeholder={t('log.path')} aria-label={t('log.path')} value={path} onChange={(e) => setPath(e.target.value)} />
      </div>
      {error && <p className="text-sm text-hud-danger" role="alert">{t(`errors.${error}`, { defaultValue: error })}</p>}
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full text-xs"><thead><tr className="text-left text-hud-muted"><th>{t('log.time')}</th><th>IP</th><th>{t('log.request')}</th><th>{t('log.code')}</th><th>{t('log.size')}</th><th>ms</th><th>{t('log.user')}</th></tr></thead>
          <tbody>{(data?.logs ?? []).map((l, i) => (
            <tr key={i} className="border-t border-hud-border/40"><td className="whitespace-nowrap">{new Date(l.ts).toLocaleTimeString()}</td><td>{l.ip}</td><td className="max-w-[16rem] truncate" title={l.path}>{l.method} {l.path}</td><td className={l.status >= 500 ? 'text-hud-danger' : l.status >= 400 ? 'text-hud-warn' : ''}>{l.status}</td><td>{fmtBytes(l.bytes)}</td><td>{l.ms}</td><td>{l.user ?? ''}</td></tr>
          ))}</tbody></table>
        {data && data.logs.length === 0 && <p className="p-2 text-sm text-hud-muted">{t('log.empty')}</p>}
      </div>
    </div>
  );
}

function Access({ id }: { id: string }) {
  const { t } = useTranslation('mod:web-server');
  const admin = useAuthRole(['admin']);
  const users = usePolled<{ users: { name: string; enabled: boolean }[] }>(admin ? `${base}/instances/${id}/users` : null, 30_000);
  const tokens = usePolled<{ tokens: { id: string; name: string; prefix: string; expiresAt: string | null }[] }>(admin ? `${base}/instances/${id}/tokens` : null, 30_000);
  const [u, setU] = useState({ name: '', password: '' });
  const [tk, setTk] = useState({ name: '', days: '' });
  const [shown, setShown] = useState<string | null>(null);
  const [link, setLink] = useState({ path: '', ttl: '3600' });
  const [linkUrl, setLinkUrl] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const run = async (fn: () => Promise<void>) => { setErr(null); try { await fn(); } catch (e) { setErr(t(`errors.${errCode(e)}`, { defaultValue: errCode(e) })); } };
  if (!admin) return <p className="p-3 text-sm text-hud-muted">{t('access.adminOnly')}</p>;
  return (
    <div className="flex flex-col gap-4 p-3" data-testid="web-access">
      <section><h4 className="hud-label mb-1">{t('access.users')}</h4>
        <ul className="text-sm">{users.data?.users.map((x) => <li key={x.name} className="flex items-center justify-between border-t border-hud-border/50 py-1 first:border-0"><span>{x.name}</span><Button onClick={() => void run(async () => { await apiFetch(`${base}/instances/${id}/users/${encodeURIComponent(x.name)}`, { method: 'DELETE' }); await users.reload(); })}>{t('actions.delete')}</Button></li>)}</ul>
        <form className="mt-2 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); void run(async () => { await apiFetch(`${base}/instances/${id}/users/${encodeURIComponent(u.name)}`, { method: 'PUT', json: { password: u.password } }); setU({ name: '', password: '' }); await users.reload(); }); }}>
          <input className={inputClass} placeholder={t('access.userName')} aria-label={t('access.userName')} value={u.name} onChange={(e) => setU({ ...u, name: e.target.value })} autoComplete="off" />
          <input className={inputClass} type="password" placeholder={t('access.password')} aria-label={t('access.password')} value={u.password} onChange={(e) => setU({ ...u, password: e.target.value })} autoComplete="new-password" minLength={8} />
          <Button type="submit" disabled={!u.name || u.password.length < 8}>{t('access.setUser')}</Button>
        </form></section>
      <section><h4 className="hud-label mb-1">{t('access.tokens')}</h4>
        <ul className="text-sm">{tokens.data?.tokens.map((x) => <li key={x.id} className="flex items-center justify-between border-t border-hud-border/50 py-1 first:border-0"><span>{x.name} <span className="text-hud-muted">{x.prefix}… {x.expiresAt ? `· ${new Date(x.expiresAt).toLocaleDateString()}` : ''}</span></span><Button onClick={() => void run(async () => { await apiFetch(`${base}/instances/${id}/tokens/${x.id}`, { method: 'DELETE' }); await tokens.reload(); })}>{t('actions.delete')}</Button></li>)}</ul>
        <form className="mt-2 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); void run(async () => { const r = await apiFetch<{ token: string }>(`${base}/instances/${id}/tokens`, { method: 'POST', json: { name: tk.name, ...(tk.days ? { expiresInDays: Number(tk.days) } : {}) } }); setShown(r.token); setTk({ name: '', days: '' }); await tokens.reload(); }); }}>
          <input className={inputClass} placeholder={t('access.tokenName')} aria-label={t('access.tokenName')} value={tk.name} onChange={(e) => setTk({ ...tk, name: e.target.value })} />
          <input className={inputClass} type="number" min={1} max={3650} placeholder={t('access.expiresDays')} aria-label={t('access.expiresDays')} value={tk.days} onChange={(e) => setTk({ ...tk, days: e.target.value })} />
          <Button type="submit" disabled={!tk.name}>{t('access.createToken')}</Button>
        </form>
        {shown && <p className="mt-2 break-all rounded-md border border-hud-warn p-2 text-xs" role="status">{t('access.tokenOnce')} <code>{shown}</code></p>}</section>
      <section><h4 className="hud-label mb-1">{t('access.signedLink')}</h4>
        <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); void run(async () => { const r = await apiFetch<{ url: string }>(`${base}/instances/${id}/signed-link`, { method: 'POST', json: { path: link.path, ttlSeconds: Number(link.ttl) } }); setLinkUrl(r.url); }); }}>
          <input className={inputClass} placeholder={t('access.linkPath')} aria-label={t('access.linkPath')} value={link.path} onChange={(e) => setLink({ ...link, path: e.target.value })} />
          <select className={inputClass} value={link.ttl} aria-label={t('access.linkTtl')} onChange={(e) => setLink({ ...link, ttl: e.target.value })}>{['900', '3600', '86400', '604800'].map((s) => <option key={s} value={s}>{t(`access.ttl.${s}`)}</option>)}</select>
          <Button type="submit" disabled={!link.path}>{t('access.makeLink')}</Button>
        </form>
        {linkUrl && <p className="mt-2 break-all text-xs"><code>{linkUrl}</code></p>}</section>
      {err && <p className="text-sm text-hud-danger" role="alert">{err}</p>}
    </div>
  );
}

export default function Workspace({ initialInstanceId }: { initialInstanceId?: string }) {
  const { t } = useTranslation('mod:web-server');
  const { data: instances = [] } = useInstances('web-server');
  const [picked, setPicked] = useState(initialInstanceId ?? '');
  const [tab, setTab] = useState<Tab>('status');
  const id = picked || instances[0]?.id || '';
  const tabs: Tab[] = ['status', 'traffic', 'log', 'access'];
  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-4 text-hud-text">
      <div className="flex items-center gap-3">
        <h2 className="text-hud-primary">{t('title')}</h2>
        <div className="w-60"><InstancePicker moduleId="web-server" value={id} onChange={(v) => setPicked(v ?? '')} /></div>
      </div>
      {!id ? <p className="p-3 text-sm text-hud-muted">{t('empty')}</p> : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div role="tablist" className="flex gap-1 border-b border-hud-border px-2">
            {tabs.map((k) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted'}`} onClick={() => setTab(k)}>{t(`tabs.${k}`)}</button>)}
          </div>
          <div className="min-h-0 flex-1 overflow-auto" role="tabpanel">
            {tab === 'status' && <Status id={id} />}{tab === 'traffic' && <Traffic id={id} />}{tab === 'log' && <Log id={id} />}{tab === 'access' && <Access id={id} />}
          </div>
        </div>
      )}
    </div>
  );
}
