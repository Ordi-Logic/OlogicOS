import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, HudPanel, InstancePicker, Sparkline, StatusDot, inputClass, useAuthRole, useInstances, useOpenInstanceCreator } from '@ologicos/sdk';
import { base, errCode, fmtBytes, usePolled, type AccessLog, type ExportView, type IdmapView, type NfsStatus, type Stats } from './api';

type Tab = 'status' | 'exports' | 'identity' | 'traffic' | 'log';
const RANGES = ['1h', '24h', '7d', '30d'] as const;

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return <div className="flex justify-between gap-3 border-t border-hud-border/50 py-1 text-sm first:border-0"><dt className="text-hud-muted">{k}</dt><dd className="min-w-0 truncate text-right">{children}</dd></div>;
}
const Err = ({ code }: { code: string }) => { const { t } = useTranslation('mod:nfs-server'); return <p className="p-3 text-sm text-hud-danger" role="alert">{t(`errors.${code}`, { defaultValue: code })}</p>; };

function Status({ id }: { id: string }) {
  const { t } = useTranslation('mod:nfs-server');
  const { data: st, error, reload } = usePolled<NfsStatus>(`${base}/instances/${id}/status`, 8_000);
  const [msg, setMsg] = useState<string | null>(null);
  const apply = async () => { setMsg(null); try { await apiFetch(`${base}/instances/${id}/apply`, { method: 'POST', json: {} }); await reload(); } catch (e) { setMsg(t(`errors.${errCode(e)}`, { defaultValue: errCode(e) })); } };
  if (error) return <Err code={error} />;
  if (!st) return <p className="p-3 text-sm text-hud-muted">…</p>;
  return (
    <div className="flex flex-col gap-3 p-3" data-testid="nfs-status">
      <div className="flex items-center gap-3"><StatusDot status={st.state} />{st.issues.length > 0 && <span className="text-sm text-hud-warn">{st.issues.map((i) => t(`errors.${i}`, { defaultValue: i })).join(' · ')}</span>}</div>
      <dl>
        <Row k={t('status.portLabel')}><span className={st.listening ? 'text-hud-ok' : 'text-hud-danger'}>{st.port} · {st.listening ? t('status.listening') : t(`errors.${st.listenCode ?? 'BIND_FAILED'}`, { defaultValue: st.listenCode ?? '' })}</span>{st.node ? ` (${t('status.satellite')})` : ''}</Row>
        {!!st.portmapPort && <Row k={t('status.portmap')}>{st.portmapPort}</Row>}
        <Row k={t('status.auth')}>{st.authMode ? t(`module.options.authMode.${st.authMode}`) : '—'}</Row>
        {st.authMode === 'idmap' && <Row k={t('status.squash')}>{st.squash ? t(`module.options.squash.${st.squash}`) : '—'}</Row>}
        <Row k={t('status.connections')}>{st.connections}</Row>
      </dl>
      <div><h4 className="hud-label mb-1">{t('status.exports')}</h4>
        <ul className="text-sm">{st.exports.map((m) => (
          <li key={m.name} className="flex justify-between gap-2 border-t border-hud-border/50 py-1 first:border-0">
            <span className="font-mono">/{m.name}</span>
            <span className={m.state === 'ok' ? 'text-hud-muted' : 'text-hud-warn'}>{t(`module.options.access.${m.access}`)}{m.state !== 'ok' && ` · ${t(`errors.SOURCE_${m.state}`, { defaultValue: m.state })}`}</span>
          </li>
        ))}</ul>
      </div>
      <div><Button onClick={() => void apply()}>{t('actions.apply')}</Button></div>
      {msg && <p className="text-sm text-hud-danger" role="alert">{msg}</p>}
    </div>
  );
}

/** Ce que voit un client + la commande de montage à copier. */
function Exports({ id }: { id: string }) {
  const { t } = useTranslation('mod:nfs-server');
  const { data, error } = usePolled<{ exports: ExportView[] }>(`${base}/instances/${id}/exports`, 15_000);
  const { data: st } = usePolled<NfsStatus>(`${base}/instances/${id}/status`, 30_000);
  const opts = (st?.port && st.port !== 2049 ? `,port=${st.port},mountport=${st.port}` : '');
  return (
    <div className="flex flex-col gap-3 p-3" data-testid="nfs-exports">
      {error && <Err code={error} />}
      <p className="text-xs text-hud-muted">{t('exports.hint')}</p>
      <ul className="flex flex-col gap-2">
        {(data?.exports ?? []).map((e) => (
          <li key={e.name} className="rounded-md border border-hud-border p-2 text-sm">
            <div className="flex justify-between gap-2"><span className="font-mono">{e.path}</span><span className="text-hud-muted">{t(`module.options.access.${e.access}`)}{e.restricted ? ` · ${t('exports.restricted')}` : ''}{e.userFolder ? ` · ${t('exports.userFolder')}` : ''}</span></div>
            <code className="mt-1 block break-all text-xs text-hud-muted">mount -t nfs -o vers=3,proto=tcp,nolock{opts} {'<'}{t('exports.host')}{'>'}:{e.path} /mnt/{e.name}</code>
          </li>
        ))}
      </ul>
      {data && data.exports.length === 0 && <p className="text-sm text-hud-muted">{t('exports.empty')}</p>}
    </div>
  );
}

function Identity({ id }: { id: string }) {
  const { t } = useTranslation('mod:nfs-server');
  const admin = useAuthRole(['admin']);
  const { data, error } = usePolled<{ idmap: IdmapView[] }>(admin ? `${base}/instances/${id}/idmap-status` : null, 15_000);
  if (!admin) return <p className="p-3 text-sm text-hud-muted">{t('identity.adminOnly')}</p>;
  return (
    <div className="flex flex-col gap-3 p-3" data-testid="nfs-identity">
      {error && <Err code={error} />}
      <p className="text-xs text-hud-muted">{t('identity.hint')}</p>
      <table className="w-full text-xs"><thead><tr className="text-left text-hud-muted"><th>uid</th><th>gid</th><th>{t('identity.account')}</th><th>{t('identity.state')}</th></tr></thead>
        <tbody>{(data?.idmap ?? []).map((e, i) => (
          <tr key={i} className="border-t border-hud-border/40"><td className="font-mono">{e.uid}</td><td className="font-mono">{e.gid ?? '*'}</td><td className="font-mono">{e.userId}</td>
            <td className={e.active ? 'text-hud-ok' : 'text-hud-danger'}>{e.active ? t('identity.active') : t('identity.inactive')}{e.role ? ` · ${e.role}` : ''}</td></tr>
        ))}</tbody></table>
      {data && data.idmap.length === 0 && <p className="text-sm text-hud-muted">{t('identity.empty')}</p>}
    </div>
  );
}

function Traffic({ id }: { id: string }) {
  const { t } = useTranslation('mod:nfs-server');
  const [range, setRange] = useState<(typeof RANGES)[number]>('24h');
  const { data: s, error } = usePolled<Stats>(`${base}/instances/${id}/stats?range=${range}`, 20_000);
  const T = s?.totals;
  const kpi = (label: string, v: string | number) => <div className="rounded-md border border-hud-border p-2"><p className="text-xs text-hud-muted">{label}</p><p className="text-lg tabular-nums">{v}</p></div>;
  return (
    <div className="flex flex-col gap-3 p-3" data-testid="nfs-traffic">
      <select className={`${inputClass} w-40`} value={range} aria-label={t('traffic.range')} onChange={(e) => setRange(e.target.value as typeof range)}>{RANGES.map((r) => <option key={r} value={r}>{t(`traffic.ranges.${r}`)}</option>)}</select>
      {error && <Err code={error} />}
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
  const { t } = useTranslation('mod:nfs-server');
  const { data, error } = usePolled<{ logs: AccessLog[] }>(`${base}/instances/${id}/logs?limit=100`, 5_000);
  return (
    <div className="flex min-h-0 flex-col gap-2 p-3" data-testid="nfs-log">
      {error && <Err code={error} />}
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full text-xs"><thead><tr className="text-left text-hud-muted"><th>{t('log.time')}</th><th>IP</th><th>uid</th><th>{t('log.export')}</th><th>{t('log.user')}</th><th>{t('log.result')}</th></tr></thead>
          <tbody>{(data?.logs ?? []).map((l, i) => (
            <tr key={i} className="border-t border-hud-border/40"><td className="whitespace-nowrap">{new Date(l.ts).toLocaleString()}</td><td>{l.ip ?? ''}</td><td className="font-mono">{l.uid ?? ''}</td><td className="font-mono">/{l.export}</td><td>{l.user ?? (l.anon ? t('log.anon') : '')}</td>
              <td className={l.ok ? 'text-hud-ok' : 'text-hud-danger'}>{l.ok ? t('log.ok') : t('log.refused')}</td></tr>
          ))}</tbody></table>
        {data && data.logs.length === 0 && <p className="p-2 text-sm text-hud-muted">{t('log.empty')}</p>}
      </div>
    </div>
  );
}

export default function Workspace({ initialInstanceId }: { initialInstanceId?: string }) {
  const { t } = useTranslation('mod:nfs-server');
  const { data: instances = [] } = useInstances('nfs-server');
  const canAdd = useAuthRole(['admin', 'operator']);
  const openCreator = useOpenInstanceCreator();
  const [picked, setPicked] = useState(initialInstanceId ?? '');
  const [tab, setTab] = useState<Tab>('status');
  const id = picked || instances[0]?.id || '';
  const tabs: Tab[] = ['status', 'exports', 'identity', 'traffic', 'log'];
  return (
    <HudPanel title={t('title')} className="h-full" actions={instances.length > 0 ? (
      <div className="w-60"><InstancePicker moduleId="nfs-server" value={id} onChange={(v) => setPicked(v ?? '')} /></div>
    ) : undefined}>
      {!id ? <div className="flex flex-col items-start gap-3 p-3"><p className="text-sm text-hud-muted">{t('empty')}</p>{canAdd && <Button variant="primary" onClick={() => openCreator('nfs-server')} data-testid="nfs-add-instance">{t('addInstance')}</Button>}</div> : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div role="tablist" className="flex gap-1 border-b border-hud-border px-2">
            {tabs.map((k) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted'}`} onClick={() => setTab(k)}>{t(`tabs.${k}`)}</button>)}
          </div>
          <div className="min-h-0 flex-1 overflow-auto" role="tabpanel">
            {tab === 'status' && <Status id={id} />}{tab === 'exports' && <Exports id={id} />}{tab === 'identity' && <Identity id={id} />}{tab === 'traffic' && <Traffic id={id} />}{tab === 'log' && <Log id={id} />}
          </div>
        </div>
      )}
    </HudPanel>
  );
}
