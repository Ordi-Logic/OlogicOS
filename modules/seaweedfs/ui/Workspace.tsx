import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, HudPanel, InstancePicker, StatusDot, inputClass, useAuthRole, useInstances, useOpenInstanceCreator } from '@ologicos/sdk';
import { base, errCode, fmtBytes, usePolled, type DatabaseSource, type Identity, type Install, type Snapshot, type SshTarget, type Volume } from './api';

type Tab = 'status' | 'volumes' | 'buckets' | 'identities' | 'install';
const ACTIONS = ['Read', 'Write', 'List', 'Tagging', 'Admin'] as const;

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return <div className="flex justify-between gap-3 border-t border-hud-border/50 py-1 text-sm first:border-0"><dt className="text-hud-muted">{k}</dt><dd className="min-w-0 truncate text-right">{children}</dd></div>;
}
function Err({ code }: { code: string }) { const { t } = useTranslation('mod:seaweedfs'); return <p className="p-3 text-sm text-hud-danger" role="alert">{t(`errors.${code}`, { defaultValue: t('errors.FAILED') })}</p>; }
const q = (id: string) => `instanceId=${encodeURIComponent(id)}`;

/** Exécute une action, affiche l'erreur éventuelle et recharge. */
function useAction(reload: () => unknown) {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); setErr(null); try { await fn(); await reload(); } catch (e) { setErr(errCode(e)); } finally { setBusy(false); } };
  return { err, busy, run };
}

function Status({ id }: { id: string }) {
  const { t } = useTranslation('mod:seaweedfs');
  const { data: st, error } = usePolled<Snapshot>(`${base}/status?${q(id)}`, 10_000);
  if (error) return <Err code={error} />;
  if (!st) return <p className="p-3 text-sm text-hud-muted">…</p>;
  return (
    <div className="flex flex-col gap-3 p-3" data-testid="sw-status">
      <div className="flex flex-wrap items-center gap-3"><StatusDot status={st.state} />{st.issues.map((i) => <span key={i} className="text-sm text-hud-warn">{t(`issues.${i}`, { defaultValue: i })}</span>)}</div>
      <dl>
        <Row k={t('status.leader')}>{st.master?.leader || '—'}</Row>
        <Row k={t('status.version')}>{st.topology?.version || '—'}</Row>
        <Row k={t('status.nodes')}>{st.topology?.nodes.length ?? '—'}</Row>
        <Row k={t('status.used')}><span className={(st.usedPct ?? 0) >= 80 ? 'text-hud-warn' : ''}>{st.usedPct ?? '—'}%</span></Row>
        <Row k={t('status.volumes')}>{st.volumes ? `${st.volumes.distinct} (${fmtBytes(st.volumes.bytes)}, ${st.volumes.files} ${t('status.files')})` : '—'}</Row>
        <Row k={t('status.filer')}>{st.filer ? <span className={st.filer.up ? 'text-hud-ok' : 'text-hud-danger'}>{st.filer.up ? t('status.up') : t('status.down')}</span> : '—'}</Row>
        <Row k={t('status.s3')}>{st.s3 ? <span className={st.s3.up ? 'text-hud-ok' : 'text-hud-danger'}>{st.s3.up ? t('status.up') : t('status.down')}</span> : '—'}</Row>
      </dl>
      <ul className="text-sm">{(st.topology?.nodes ?? []).map((n) => (
        <li key={n.url} className="flex justify-between gap-2 border-t border-hud-border/50 py-1 first:border-0"><span className="font-mono">{n.url}</span><span className="text-hud-muted">{n.volumes}/{n.max}</span></li>
      ))}</ul>
    </div>
  );
}

function Volumes({ id, canEdit }: { id: string; canEdit: boolean }) {
  const { t } = useTranslation('mod:seaweedfs');
  const { data, error, reload } = usePolled<{ volumes: Volume[] }>(`${base}/volumes?${q(id)}`, 20_000);
  const { err, busy, run } = useAction(reload);
  const [repl, setRepl] = useState<Record<number, string>>({});
  const post = (path: string, json: object) => apiFetch(`${base}/${path}`, { method: 'POST', json: { instanceId: id, ...json } });
  return (
    <div className="flex flex-col gap-3 p-3" data-testid="sw-volumes">
      {error && <Err code={error} />}{err && <Err code={err} />}
      {canEdit && <div className="flex gap-2">
        <Button disabled={busy} onClick={() => void run(() => post('volumes/grow', { count: 1 }))}>{t('volumes.grow')}</Button>
        <Button disabled={busy} onClick={() => void run(() => post('volumes/vacuum', {}))}>{t('volumes.vacuum')}</Button>
      </div>}
      <table className="w-full text-sm">
        <thead className="text-left text-hud-muted"><tr><th>#</th><th>{t('volumes.node')}</th><th>{t('volumes.size')}</th><th>{t('volumes.replication')}</th><th /></tr></thead>
        <tbody>{(data?.volumes ?? []).map((v) => (
          <tr key={`${v.id}-${v.node}`} className="border-t border-hud-border/50">
            <td>{v.id}</td><td className="font-mono">{v.node}</td><td>{fmtBytes(v.size)}{v.readOnly && <span className="ml-1 text-hud-warn">{t('volumes.readOnly')}</span>}</td>
            <td>{canEdit ? <span className="flex gap-1"><input className={`${inputClass} w-16`} aria-label={t('volumes.replication')} value={repl[v.id] ?? v.replication} maxLength={3} onChange={(e) => setRepl({ ...repl, [v.id]: e.target.value })} />
              <Button disabled={busy || !/^[0-2]{3}$/.test(repl[v.id] ?? v.replication)} onClick={() => void run(() => post('volumes/replication', { volumeId: v.id, replication: repl[v.id] ?? v.replication }))}>{t('actions.apply')}</Button></span> : v.replication}</td><td />
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function Buckets({ id, canEdit }: { id: string; canEdit: boolean }) {
  const { t } = useTranslation('mod:seaweedfs');
  const { data, error, reload } = usePolled<{ buckets: string[] }>(`${base}/buckets?${q(id)}`, 20_000);
  const { err, busy, run } = useAction(reload);
  const [name, setName] = useState('');
  const [info, setInfo] = useState<string | null>(null);
  const create = (e: FormEvent) => { e.preventDefault(); void run(async () => { await apiFetch(`${base}/buckets`, { method: 'POST', json: { instanceId: id, name } }); setName(''); }); };
  const toFm = (bucket: string) => void run(async () => { await apiFetch(`${base}/file-manager-source`, { method: 'POST', json: { instanceId: id, bucket } }); setInfo(t('buckets.sourceCreated', { bucket })); });
  return (
    <div className="flex flex-col gap-3 p-3" data-testid="sw-buckets">
      {error && <Err code={error} />}{err && <Err code={err} />}{info && <p className="text-sm text-hud-ok" role="status">{info}</p>}
      {canEdit && <form className="flex gap-2" onSubmit={create}><input className={inputClass} aria-label={t('buckets.name')} placeholder={t('buckets.name')} value={name} onChange={(e) => setName(e.target.value)} /><Button type="submit" disabled={busy || name.length < 3}>{t('actions.create')}</Button></form>}
      <ul className="text-sm">{(data?.buckets ?? []).map((b) => (
        <li key={b} className="flex items-center justify-between gap-2 border-t border-hud-border/50 py-1 first:border-0"><span className="font-mono">{b}</span>
          {canEdit && <span className="flex gap-2"><Button disabled={busy} onClick={() => toFm(b)}>{t('buckets.toFileManager')}</Button>
            <Button disabled={busy} onClick={() => { if (window.confirm(t('buckets.confirmDelete', { bucket: b }))) void run(() => apiFetch(`${base}/buckets/${encodeURIComponent(b)}?${q(id)}`, { method: 'DELETE' })); }}>{t('actions.delete')}</Button></span>}
        </li>
      ))}</ul>
    </div>
  );
}

function Identities({ id }: { id: string }) {
  const { t } = useTranslation('mod:seaweedfs');
  const { data, error, reload } = usePolled<{ identities: Identity[] }>(`${base}/identities?${q(id)}`, 30_000);
  const { err, busy, run } = useAction(reload);
  const [name, setName] = useState('');
  const [bucket, setBucket] = useState('');
  const [actions, setActions] = useState<string[]>(['Read', 'List']);
  const [created, setCreated] = useState<{ accessKey: string; secretKey: string } | null>(null);
  const create = (e: FormEvent) => { e.preventDefault(); void run(async () => { const r = await apiFetch<{ accessKey: string; secretKey: string }>(`${base}/identities`, { method: 'POST', json: { instanceId: id, name, actions, ...(bucket ? { bucket } : {}) } }); setCreated(r); setName(''); }); };
  return (
    <div className="flex flex-col gap-3 p-3" data-testid="sw-identities">
      {error && <Err code={error} />}{err && <Err code={err} />}
      <form className="flex flex-wrap items-end gap-2" onSubmit={create}>
        <input className={inputClass} aria-label={t('identities.name')} placeholder={t('identities.name')} value={name} onChange={(e) => setName(e.target.value)} />
        <input className={inputClass} aria-label={t('identities.bucket')} placeholder={t('identities.bucket')} value={bucket} onChange={(e) => setBucket(e.target.value)} />
        {ACTIONS.map((a) => <label key={a} className="flex items-center gap-1 text-xs"><input type="checkbox" checked={actions.includes(a)} onChange={(e) => setActions(e.target.checked ? [...actions, a] : actions.filter((x) => x !== a))} />{a}</label>)}
        <Button type="submit" disabled={busy || name.length < 2 || !actions.length}>{t('actions.create')}</Button>
      </form>
      {created && <div className="rounded-md border border-hud-warn p-2 text-sm" role="status"><p className="text-hud-warn">{t('identities.showOnce')}</p><code className="block break-all">{created.accessKey}</code><code className="block break-all">{created.secretKey}</code><Button onClick={() => setCreated(null)}>{t('actions.close')}</Button></div>}
      <ul className="text-sm">{(data?.identities ?? []).map((i) => (
        <li key={i.name} className="flex items-center justify-between gap-2 border-t border-hud-border/50 py-1 first:border-0"><span><span className="font-mono">{i.name}</span> <span className="text-hud-muted">{i.actions.join(', ')} · {i.keys} {t('identities.keys')}</span></span>
          <Button disabled={busy} onClick={() => { if (window.confirm(t('identities.confirmDelete', { name: i.name }))) void run(() => apiFetch(`${base}/identities/${encodeURIComponent(i.name)}?${q(id)}`, { method: 'DELETE' })); }}>{t('actions.delete')}</Button></li>
      ))}</ul>
    </div>
  );
}

type Role = 'master' | 'volume' | 'filer' | 's3';
const ROLES: Role[] = ['master', 'volume', 'filer', 's3'];
interface Comp { id: number; role: Role; target: string; dataDir: string; maxVolumes: string }
const DB_NAME_RE = /^[A-Za-z0-9_-]{1,63}$/;

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return <label className="flex min-w-0 flex-col gap-1 text-xs"><span className="font-medium text-hud-primary">{label}</span>{children}{hint && <span className="text-hud-muted">{hint}</span>}</label>;
}

function InstallTab() {
  const { t } = useTranslation('mod:seaweedfs');
  const { data: tg } = usePolled<{ targets: SshTarget[] }>(`${base}/ssh-targets`, 60_000);
  const { data: dbs } = usePolled<{ databases: DatabaseSource[] }>(`${base}/database-sources`, 60_000);
  const [name, setName] = useState('SeaweedFS');
  const [mode, setMode] = useState<'server' | 'cluster'>('server');
  const [method, setMethod] = useState<'docker' | 'native'>('docker');
  const [version, setVersion] = useState('latest');
  const [replication, setReplication] = useState('000');
  const nextId = useRef(4);
  const [comps, setComps] = useState<Comp[]>(ROLES.map((role, i) => ({ id: i, role, target: '', dataDir: '', maxVolumes: '' })));
  const [server, setServer] = useState('');
  const [storeId, setStoreId] = useState('');
  const [storeDb, setStoreDb] = useState('seaweedfs');
  const [run, setRun] = useState<Install | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const targets = tg?.targets ?? [];
  const databases = dbs?.databases ?? [];
  const count = (r: Role) => comps.filter((c) => c.role === r).length;
  const store = storeId ? { instanceId: storeId, database: storeDb } : undefined;
  const problems: string[] = [];
  if (mode === 'server' ? !server : comps.some((c) => !c.target)) problems.push('pickTargets');
  if (mode === 'cluster') {
    if (![1, 3, 5].includes(count('master'))) problems.push('masterCount');
    if (!count('volume')) problems.push('needVolume');
    if (count('s3') && !count('filer')) problems.push('s3NeedsFiler');
    if (count('filer') > 1 && !storeId) problems.push('filerStoreRequired');
    if (comps.some((c, i) => comps.findIndex((x) => x.role === c.role && x.target && x.target === c.target) !== i)) problems.push('duplicate');
  }
  if (storeId && !DB_NAME_RE.test(storeDb)) problems.push('dbName');
  const body = {
    name, version, replication, ...(store ? { filerStore: store } : {}),
    components: mode === 'server' ? [{ role: 'server', target: server, method }] : comps.map((c) => ({ role: c.role, target: c.target, method, ...(c.dataDir ? { dataDir: c.dataDir } : {}), ...(c.maxVolumes ? { maxVolumes: Number(c.maxVolumes) } : {}) })),
  };
  const start = async () => {
    setErr(null);
    try { const { installId } = await apiFetch<{ installId: string }>(`${base}/install`, { method: 'POST', json: body }); setRun({ installId, name, status: 'running', step: 'start', percent: 0, code: null, instanceId: null, log: [] }); } catch (e) { setErr(errCode(e)); }
  };
  usePolledInstall(run, setRun);
  const patch = (id: number, p: Partial<Comp>) => setComps(comps.map((x) => (x.id === id ? { ...x, ...p } : x)));
  const add = (role: Role) => { setComps([...comps, { id: nextId.current, role, target: '', dataDir: '', maxVolumes: '' }]); nextId.current += 1; };
  const pick = (v: string, set: (s: string) => void, label: string) => (
    <Field label={label}><select className={inputClass} value={v} onChange={(e) => set(e.target.value)}><option value="">{t('install.chooseTarget')}</option>{targets.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.host})</option>)}</select></Field>
  );
  const storeBlock = (
    <fieldset className="flex flex-col gap-2 rounded-md border border-hud-border p-2">
      <legend className="px-1 text-xs font-medium text-hud-primary">{t('install.store.title')}</legend>
      <p className="text-xs text-hud-muted">{t('install.store.hint')}</p>
      <div className="flex flex-wrap gap-2">
        <Field label={t('install.store.source')} hint={databases.length ? undefined : t('install.store.none')}>
          <select className={inputClass} value={storeId} onChange={(e) => setStoreId(e.target.value)}>
            <option value="">{t('install.store.embedded')}</option>
            {databases.map((d) => <option key={d.sourceInstanceId} value={d.sourceInstanceId}>{d.name} ({d.engine === 'postgres' ? `PostgreSQL ${d.host}:${d.port}` : 'MongoDB'})</option>)}
          </select>
        </Field>
        {storeId && <Field label={t('install.store.database')} hint={t(`install.store.dbHint.${databases.find((d) => d.sourceInstanceId === storeId)?.engine ?? 'postgres'}`)}>
          <input className={inputClass} value={storeDb} maxLength={63} onChange={(e) => setStoreDb(e.target.value)} />
        </Field>}
      </div>
    </fieldset>
  );
  return (
    <div className="flex flex-col gap-3 p-3" data-testid="sw-install">
      <p className="text-xs text-hud-muted">{t('install.hint')}</p>
      <div className="flex flex-wrap gap-2">
        <Field label={t('install.name')}><input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={t('install.topology')}><select className={inputClass} value={mode} onChange={(e) => setMode(e.target.value as 'server' | 'cluster')}><option value="server">{t('install.server')}</option><option value="cluster">{t('install.cluster')}</option></select></Field>
        <Field label={t('install.method')}><select className={inputClass} value={method} onChange={(e) => setMethod(e.target.value as 'docker' | 'native')}><option value="docker">Docker</option><option value="native">{t('install.native')}</option></select></Field>
        <Field label={t('install.version')} hint={t('install.versionHint')}><input className={`${inputClass} w-28`} value={version} onChange={(e) => setVersion(e.target.value)} /></Field>
        <Field label={t('install.replication')} hint={t('install.replicationHint')}><input className={`${inputClass} w-20`} value={replication} maxLength={3} onChange={(e) => setReplication(e.target.value)} /></Field>
      </div>
      {mode === 'server' ? pick(server, setServer, t('install.target')) : ROLES.map((role) => (
        <fieldset key={role} className="flex flex-col gap-2 rounded-md border border-hud-border p-2">
          <legend className="px-1 text-xs font-medium text-hud-primary">{t(`install.roles.${role}.title`)} ({count(role)})</legend>
          <p className="text-xs text-hud-muted">{t(`install.roles.${role}.hint`)}</p>
          {comps.filter((c) => c.role === role).map((c) => (
            <div key={c.id} className="flex flex-wrap items-end gap-2">
              {pick(c.target, (v) => patch(c.id, { target: v }), t('install.target'))}
              <Field label={t('install.dataDir')}><input className={`${inputClass} w-48`} value={c.dataDir} placeholder={`/var/lib/seaweedfs/${role}`} onChange={(e) => patch(c.id, { dataDir: e.target.value })} /></Field>
              {role === 'volume' && <Field label={t('install.maxVolumes')} hint={t('install.maxVolumesHint')}><input className={`${inputClass} w-24`} inputMode="numeric" value={c.maxVolumes} placeholder="100" onChange={(e) => patch(c.id, { maxVolumes: e.target.value.replace(/\D/g, '').slice(0, 5) })} /></Field>}
              <Button variant="ghost" aria-label={t('install.removeMachine')} onClick={() => setComps(comps.filter((x) => x.id !== c.id))}>{t('install.removeMachine')}</Button>
            </div>
          ))}
          {!count(role) && <p className="text-xs text-hud-muted">{t('install.roles.empty')}</p>}
          <div><Button variant="ghost" onClick={() => add(role)}>{t('install.addMachine')}</Button></div>
        </fieldset>
      ))}
      {storeBlock}
      {problems.length > 0 && <ul className="list-disc pl-5 text-xs text-hud-warn" aria-live="polite">{problems.map((p) => <li key={p}>{t(`install.problems.${p}`)}</li>)}</ul>}
      <div><Button variant="primary" disabled={problems.length > 0 || run?.status === 'running'} onClick={() => void start()}>{t('install.start')}</Button></div>
      {err && <Err code={err} />}
      {run && <div className="rounded-md border border-hud-border p-2 text-sm" aria-live="polite">
        <p>{t(`install.status.${run.status}`)} · {run.step} · {run.percent}%{run.code && <span className="ml-2 text-hud-danger">{t(`errors.${run.code}`, { defaultValue: run.code })}</span>}</p>
        <pre className="mt-1 max-h-40 overflow-auto text-xs text-hud-muted">{run.log.join('\n')}</pre>
      </div>}
    </div>
  );
}

function usePolledInstall(run: Install | null, set: (r: Install) => void) {
  useEffect(() => {
    if (!run || run.status !== 'running') return undefined;
    const i = setInterval(() => { apiFetch<Install>(`${base}/install/${run.installId}`).then(set).catch(() => {}); }, 2000);
    return () => clearInterval(i);
  }, [run, set]);
}

export default function Workspace({ initialInstanceId }: { initialInstanceId?: string }) {
  const { t } = useTranslation('mod:seaweedfs');
  const { data: instances = [] } = useInstances('seaweedfs');
  const canEdit = useAuthRole(['admin', 'operator']);
  const isAdmin = useAuthRole(['admin']);
  const openCreator = useOpenInstanceCreator();
  const [picked, setPicked] = useState(initialInstanceId ?? '');
  const [tab, setTab] = useState<Tab>('status');
  const id = picked || instances[0]?.id || '';
  const tabs: Tab[] = ['status', 'volumes', 'buckets', ...(canEdit ? ['identities' as Tab] : []), ...(isAdmin ? ['install' as Tab] : [])];
  const active = tabs.includes(tab) ? tab : 'status';
  return (
    <HudPanel title={t('workspace.title')} className="h-full" actions={instances.length > 0 ? <div className="w-60"><InstancePicker moduleId="seaweedfs" value={id} onChange={(v) => setPicked(v ?? '')} /></div> : undefined}>
      <div className="flex min-h-0 flex-1 flex-col">
        <div role="tablist" className="flex gap-1 border-b border-hud-border px-2">
          {tabs.map((k) => <button key={k} type="button" role="tab" aria-selected={active === k} className={`px-3 py-1.5 text-sm ${active === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted'}`} onClick={() => setTab(k)}>{t(`tabs.${k}`)}</button>)}
        </div>
        <div className="min-h-0 flex-1 overflow-auto" role="tabpanel">
          {active === 'install' ? <InstallTab /> : !id ? (
            <div className="flex flex-col items-start gap-3 p-3"><p className="text-sm text-hud-muted">{t('workspace.empty')}</p>{canEdit && <Button variant="primary" onClick={() => openCreator('seaweedfs')}>{t('workspace.add')}</Button>}</div>
          ) : (<>
            {active === 'status' && <Status id={id} />}{active === 'volumes' && <Volumes id={id} canEdit={canEdit} />}{active === 'buckets' && <Buckets id={id} canEdit={canEdit} />}{active === 'identities' && <Identities id={id} />}
          </>)}
        </div>
      </div>
    </HudPanel>
  );
}
