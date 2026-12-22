import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, InstancePicker, Sparkline, StatusDot, inputClass, useAuthRole, useInstances, useOpenInstanceCreator } from '@ologicos/sdk';
import { base, errCode, fmtBytes, usePolled, type DeployResult, type DhcpHints, type ServerStatus, type Stats, type Template, type TransferLog } from './api';

type Tab = 'status' | 'templates' | 'dhcp' | 'log';
const RANGES = ['1h', '24h', '7d', '30d'] as const;
const SNIPPETS = ['isc', 'dnsmasq', 'windows', 'opnsense', 'pfsense', 'mikrotik'] as const;

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return <div className="flex justify-between gap-3 border-t border-hud-border/50 py-1 text-sm first:border-0"><dt className="text-hud-muted">{k}</dt><dd className="min-w-0 truncate text-right">{children}</dd></div>;
}
const Err = ({ code }: { code: string | null }) => {
  const { t } = useTranslation('mod:tftp-server');
  return code ? <p className="text-sm text-hud-danger" role="alert">{t(`errors.${code}`, { defaultValue: code })}</p> : null;
};

function Status({ id }: { id: string }) {
  const { t } = useTranslation('mod:tftp-server');
  const { data: st, error, reload } = usePolled<ServerStatus>(`${base}/instances/${id}/status`, 8_000);
  const [range, setRange] = useState<(typeof RANGES)[number]>('24h');
  const { data: s } = usePolled<Stats>(`${base}/instances/${id}/stats?range=${range}`, 20_000);
  const [msg, setMsg] = useState<string | null>(null);
  const apply = async () => { setMsg(null); try { await apiFetch(`${base}/instances/${id}/apply`, { method: 'POST', json: {} }); await reload(); } catch (e) { setMsg(errCode(e)); } };
  if (error) return <div className="p-3"><Err code={error} /></div>;
  if (!st) return <p className="p-3 text-sm text-hud-muted">…</p>;
  const T = s?.totals;
  const kpi = (label: string, v: string | number) => <div className="rounded-md border border-hud-border p-2"><p className="text-xs text-hud-muted">{label}</p><p className="text-lg tabular-nums">{v}</p></div>;
  return (
    <div className="flex flex-col gap-3 p-3" data-testid="tftp-status">
      <div className="flex items-center gap-3"><StatusDot status={st.state} />{st.issues.length > 0 && <span className="text-sm text-hud-warn">{st.issues.map((i) => t(`errors.${i}`, { defaultValue: i })).join(' · ')}</span>}</div>
      <dl>
        <Row k={t('status.address')}>{`tftp://${st.serverIp ?? t('status.host')}:${st.port ?? ''}`}{st.node ? ` (${t('status.satellite')})` : ''}</Row>
        <Row k={t('status.portLabel')}><span className={st.listening ? 'text-hud-ok' : 'text-hud-danger'}>UDP {st.port} · {st.listening ? t('status.listening') : t(`errors.${st.listenCode ?? 'BIND_FAILED'}`, { defaultValue: st.listenCode ?? '' })}</span></Row>
        <Row k={t('status.source')}><span className={st.sourceState === 'ok' ? '' : 'text-hud-warn'}>{st.source ?? '—'}{st.rootPath ? ` /${st.rootPath}` : ''}{st.sourceState !== 'ok' && st.sourceState !== 'unknown' ? ` · ${t(`errors.SOURCE_${st.sourceState}`, { defaultValue: st.sourceState })}` : ''}</span></Row>
        <Row k={t('status.mode')}>{st.readOnly ? t('status.readOnly') : t('status.readWrite')}</Row>
        <Row k={t('status.transfers')}>{st.transfers}</Row>
      </dl>
      <div className="flex items-center gap-2">
        <Button onClick={() => void apply()}>{t('actions.apply')}</Button>
        <select className={`${inputClass} ml-auto w-40`} value={range} aria-label={t('traffic.range')} onChange={(e) => setRange(e.target.value as typeof range)}>{RANGES.map((r) => <option key={r} value={r}>{t(`traffic.ranges.${r}`)}</option>)}</select>
      </div>
      {msg && <Err code={msg} />}
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        {kpi(t('traffic.transfers'), T?.transfers ?? 0)}{kpi(t('traffic.peak'), T?.peak ?? 0)}{kpi(t('traffic.read'), fmtBytes(T?.readBytes ?? 0))}{kpi(t('traffic.written'), fmtBytes(T?.writeBytes ?? 0))}
        {kpi(t('traffic.reads'), T?.reads ?? 0)}{kpi(t('traffic.writes'), T?.writes ?? 0)}{kpi(t('traffic.denied'), T?.denied ?? 0)}{kpi(t('traffic.errors'), T?.errors ?? 0)}
      </div>
      <div><h4 className="hud-label mb-1">{t('chart.transfer')}</h4><Sparkline values={(s?.series ?? []).map((x) => x.readBytes + x.writeBytes)} min={0} label={t('chart.transfer')} className="text-hud-ok" height={64} /></div>
    </div>
  );
}

function Templates({ id }: { id: string }) {
  const { t } = useTranslation('mod:tftp-server');
  const { data, error } = usePolled<{ templates: Template[] }>(`${base}/templates`, 0);
  const role = useAuthRole(['admin', 'operator']);
  const [overwrite, setOverwrite] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<DeployResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const deploy = async (template: string) => {
    setBusy(template); setErr(null); setResult(null);
    try { setResult(await apiFetch<DeployResult>(`${base}/instances/${id}/deploy`, { method: 'POST', json: { template, overwrite } })); } catch (e) { setErr(errCode(e)); } finally { setBusy(null); }
  };
  return (
    <div className="flex flex-col gap-3 p-3" data-testid="tftp-templates">
      <p className="text-sm text-hud-muted">{t('templates.intro')}</p>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} data-testid="tftp-overwrite" />{t('templates.overwrite')}</label>
      <Err code={error ?? err} />
      <ul className="flex flex-col gap-2">
        {(data?.templates ?? []).map((tpl) => (
          <li key={tpl.id} className="flex flex-col gap-1 rounded-md border border-hud-border p-2" data-testid={`tftp-template-${tpl.id}`}>
            <div className="flex items-center justify-between gap-2"><span className="font-medium">{t(`templates.items.${tpl.id}.name`)}</span>
              {role && <Button onClick={() => void deploy(tpl.id)} disabled={busy !== null} data-testid={`tftp-deploy-${tpl.id}`}>{busy === tpl.id ? t('templates.deploying') : t('templates.deploy')}</Button>}</div>
            <p className="text-xs text-hud-muted">{t(`templates.items.${tpl.id}.desc`)}</p>
            <ul className="text-xs">
              {tpl.files.map((f) => <li key={f.path} className="flex justify-between gap-2"><span className="font-mono">{f.path}</span><span className="text-hud-muted">{t(`templates.kind.${f.kind}`)}{f.source ? ` · ${f.source}` : ''}</span></li>)}
            </ul>
          </li>
        ))}
      </ul>
      {result && (
        <div className="rounded-md border border-hud-border p-2 text-sm" role="status" data-testid="tftp-deploy-result">
          <h4 className="hud-label mb-1">{t('templates.result')}</h4>
          <ul>{result.files.map((f) => <li key={f.path} className="flex justify-between gap-2"><span className="font-mono">{f.path}</span>
            <span className={f.status === 'written' ? 'text-hud-ok' : f.status === 'exists' ? 'text-hud-muted' : 'text-hud-danger'}>{t(`templates.status.${f.status}`)}{f.code ? ` · ${t(`errors.${f.code}`, { defaultValue: f.code })}` : ''}</span></li>)}</ul>
          {result.missing.length > 0 && <p className="mt-2 text-hud-warn">{t('templates.missing', { files: result.missing.join(', ') })}</p>}
        </div>
      )}
    </div>
  );
}

function Dhcp({ id }: { id: string }) {
  const { t } = useTranslation('mod:tftp-server');
  const { data: st } = usePolled<ServerStatus>(`${base}/instances/${id}/status`, 0);
  const { data: tpls } = usePolled<{ templates: Template[] }>(`${base}/templates`, 0);
  const [template, setTemplate] = useState('ipxe');
  const [ip, setIp] = useState('');
  const [snip, setSnip] = useState<(typeof SNIPPETS)[number]>('isc');
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (st?.serverIp && !ip) setIp(st.serverIp); }, [st?.serverIp, ip]);
  const ipOk = ip === '' || /^\d{1,3}(\.\d{1,3}){3}$/.test(ip);
  const { data: h, error } = usePolled<DhcpHints>(ipOk ? `${base}/instances/${id}/dhcp?template=${template}${ip ? `&serverIp=${encodeURIComponent(ip)}` : ''}` : null, 0);
  const copy = async () => { if (!h) return; try { await navigator.clipboard.writeText(h.snippets[snip]); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { setCopied(false); } };
  return (
    <div className="flex flex-col gap-3 p-3" data-testid="tftp-dhcp">
      <p className="text-sm text-hud-muted">{t('dhcp.intro')}</p>
      <div className="flex flex-wrap gap-3">
        <label className="flex flex-col gap-1 text-sm">{t('dhcp.template')}
          <select className={`${inputClass} w-56`} value={template} onChange={(e) => setTemplate(e.target.value)} data-testid="tftp-dhcp-template">{(tpls?.templates ?? []).map((x) => <option key={x.id} value={x.id}>{t(`templates.items.${x.id}.name`)}</option>)}</select></label>
        <label className="flex flex-col gap-1 text-sm">{t('dhcp.serverIp')}
          <input className={`${inputClass} w-44`} value={ip} placeholder={t('dhcp.serverIpHint')} onChange={(e) => setIp(e.target.value.trim())} data-testid="tftp-dhcp-ip" /></label>
      </div>
      {!ipOk && <p className="text-sm text-hud-danger" role="alert">{t('errors.INVALID_INPUT')}</p>}
      <Err code={error} />
      {h && (
        <>
          {!h.serverIp && <p className="text-sm text-hud-warn" role="status">{t('dhcp.noIp')}</p>}
          <div><h4 className="hud-label mb-1">{t('dhcp.options')}</h4>
            <table className="w-full text-xs"><tbody>
              {h.options.map((o) => <tr key={o.code} className="border-t border-hud-border/40"><td className="py-1 pr-2 font-mono">{o.code}</td><td className="pr-2 text-hud-muted">{t(`dhcp.optionNames.${o.code}`)}</td><td className="font-mono">{o.code === 93 ? t('dhcp.archSelect') : o.code === 175 ? t('dhcp.ipxeDetect') : o.value}</td></tr>)}
            </tbody></table></div>
          <div><h4 className="hud-label mb-1">{t('dhcp.bootfiles')}</h4>
            <ul className="text-sm">
              {(['bios', 'uefi64', 'arm64', 'ipxeScript'] as const).map((k) => h.bootfiles[k] && <li key={k} className="flex justify-between gap-2 border-t border-hud-border/40 py-1 first:border-0"><span className="text-hud-muted">{t(`dhcp.arch.${k}`)}</span><span className="font-mono">{h.bootfiles[k]}</span></li>)}
            </ul></div>
          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <div role="tablist" className="flex gap-1">{SNIPPETS.map((k) => <button key={k} type="button" role="tab" aria-selected={snip === k} className={`px-2 py-1 text-xs ${snip === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted'}`} onClick={() => setSnip(k)}>{t(`dhcp.snippets.${k}`)}</button>)}</div>
              <Button className="ml-auto" onClick={() => void copy()} data-testid="tftp-dhcp-copy">{copied ? t('dhcp.copied') : t('dhcp.copy')}</Button>
            </div>
            <pre className="max-h-72 overflow-auto rounded-md border border-hud-border bg-hud-surface p-2 font-mono text-xs" data-testid="tftp-dhcp-snippet">{h.snippets[snip]}</pre>
          </div>
          <div><h4 className="hud-label mb-1">{t('dhcp.notesTitle')}</h4>
            <ul className="list-disc pl-5 text-sm">{h.notes.map((n) => <li key={n}>{t(`dhcp.notes.${n}`, { port: h.port })}</li>)}</ul></div>
        </>
      )}
    </div>
  );
}

function Log({ id }: { id: string }) {
  const { t } = useTranslation('mod:tftp-server');
  const { data, error } = usePolled<{ logs: TransferLog[] }>(`${base}/instances/${id}/logs?limit=100`, 5_000);
  return (
    <div className="flex min-h-0 flex-col gap-2 p-3" data-testid="tftp-log">
      <Err code={error} />
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full text-xs"><thead><tr className="text-left text-hud-muted"><th>{t('log.time')}</th><th>IP</th><th>{t('log.op')}</th><th>{t('log.file')}</th><th>{t('log.result')}</th><th>{t('log.bytes')}</th></tr></thead>
          <tbody>{(data?.logs ?? []).map((l, i) => (
            <tr key={i} className="border-t border-hud-border/40"><td className="whitespace-nowrap">{new Date(l.ts).toLocaleString()}</td><td>{l.ip ?? ''}</td><td>{t(`log.ops.${l.op}`)}</td><td className="max-w-64 truncate font-mono">{l.file}</td>
              <td className={l.ok ? 'text-hud-ok' : 'text-hud-danger'}>{l.ok ? t('log.ok') : t(`log.codes.${l.code ?? 'ERROR'}`, { defaultValue: l.code ?? '' })}</td><td className="tabular-nums">{l.bytes ? fmtBytes(l.bytes) : ''}</td></tr>
          ))}</tbody></table>
        {data && data.logs.length === 0 && <p className="p-2 text-sm text-hud-muted">{t('log.empty')}</p>}
      </div>
    </div>
  );
}

export default function Workspace({ initialInstanceId }: { initialInstanceId?: string }) {
  const { t } = useTranslation('mod:tftp-server');
  const { data: instances = [] } = useInstances('tftp-server');
  const canAdd = useAuthRole(['admin', 'operator']);
  const openCreator = useOpenInstanceCreator();
  const [picked, setPicked] = useState(initialInstanceId ?? '');
  const [tab, setTab] = useState<Tab>('status');
  const id = picked || instances[0]?.id || '';
  const tabs: Tab[] = ['status', 'templates', 'dhcp', 'log'];
  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      {instances.length > 0 && <div className="w-60 px-3 pt-3"><InstancePicker moduleId="tftp-server" value={id} onChange={(v) => setPicked(v ?? '')} /></div>}
      {!id ? <div className="flex flex-col items-start gap-3 p-3"><p className="text-sm text-hud-muted">{t('empty')}</p>{canAdd && <Button variant="primary" onClick={() => openCreator('tftp-server')} data-testid="tftp-add-instance">{t('addInstance')}</Button>}</div> : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div role="tablist" className="flex gap-1 border-b border-hud-border px-2">
            {tabs.map((k) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted'}`} onClick={() => setTab(k)}>{t(`tabs.${k}`)}</button>)}
          </div>
          <div className="min-h-0 flex-1 overflow-auto" role="tabpanel">
            {tab === 'status' && <Status id={id} />}{tab === 'templates' && <Templates id={id} />}{tab === 'dhcp' && <Dhcp id={id} />}{tab === 'log' && <Log id={id} />}
          </div>
        </div>
      )}
    </div>
  );
}
