import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, InstancePicker, inputClass, useAuthRole, useInstances, type WorkspaceProps } from '@ologicos/sdk';
import { base, type Exposure, type Obj, type Status } from './api';

const TABS = ['overview', 'exposure', 'routes', 'logs'] as const;
const MIDDLEWARE_TYPES = ['basicAuth', 'redirectHttps', 'ipAllowList', 'rateLimit', 'stripPrefix', 'securityHeaders'] as const;
const csv = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

/** Sélection des middlewares définis (cases à cocher). */
function Picker({ all, value, onChange, disabled }: { all: string[]; value: string[]; onChange: (v: string[]) => void; disabled?: boolean }) {
  return (
    <span className="flex flex-wrap gap-2 text-xs">{all.map((m) => (
      <label key={m} className="flex items-center gap-1"><input type="checkbox" disabled={disabled} checked={value.includes(m)} onChange={(e) => onChange(e.target.checked ? [...value, m] : value.filter((x) => x !== m))} />{m}</label>
    ))}</span>
  );
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:traefik');
  const { data: instances = [] } = useInstances('traefik');
  const [picked, setPicked] = useState(initialInstanceId ?? '');
  const id = picked || instances[0]?.id || '';
  const isAdmin = useAuthRole(['admin']);
  const canWrite = useAuthRole(['admin', 'operator']);
  const [tab, setTab] = useState<(typeof TABS)[number]>('overview');
  const [status, setStatus] = useState<Status | null>(null);
  const [exposures, setExposures] = useState<Exposure[]>([]);
  const [objects, setObjects] = useState<Obj[]>([]);
  const [lines, setLines] = useState<string[]>([]);
  const [form, setForm] = useState({ name: '', host: '', url: '' });
  const [routeMws, setRouteMws] = useState<string[]>([]);
  const [mw, setMw] = useState({ type: 'basicAuth', name: '', username: '', password: '', sourceRange: '', average: '50', prefixes: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const run = useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true); setErr(null);
    try { await fn(); } catch (e) { setErr(e instanceof ApiError ? e.message : String(e)); }
    setBusy(false);
  }, []);
  const load = useCallback(() => (id ? run(async () => {
    setStatus(await apiFetch<Status>(`${base(id)}/status`));
    if (tab === 'exposure') setExposures(await apiFetch<Exposure[]>('/api/exposure'));
    if (tab === 'routes' || tab === 'exposure') setObjects((await apiFetch<{ objects: Obj[] }>(`${base(id)}/objects`)).objects);
    if (tab === 'logs' && canWrite) setLines((await apiFetch<{ lines: string[] }>(`${base(id)}/logs`)).lines);
  }) : undefined), [id, tab, canWrite, run]);
  useEffect(() => { void load(); }, [load]);

  const act = (fn: () => Promise<unknown>) => run(fn).then(load);
  // Après un opt-in ou une route, la configuration déjà installée est repoussée par le job ; l'admin peut l'appliquer tout de suite.
  const apply = () => act(() => apiFetch(`${base(id)}/apply`, { method: 'POST' }));
  const setExposure = (x: Exposure, patch: object) => act(() => apiFetch(`/api/exposure/${x.moduleId}/${x.instanceId}/${x.exposeId}`, {
    method: 'PUT', json: { enabled: x.requested, subdomain: x.subdomain, tls: x.tls, middlewares: x.middlewares, host: x.hostOverride, publicPort: x.publicPort, ...patch },
  }));
  const addRoute = (e: FormEvent) => {
    e.preventDefault();
    void act(async () => {
      await apiFetch(`${base(id)}/objects/service`, { method: 'POST', json: { name: form.name, urls: [form.url] } });
      await apiFetch(`${base(id)}/objects/router`, { method: 'POST', json: { name: form.name, hosts: [form.host], service: form.name, middlewares: routeMws } });
      setForm({ name: '', host: '', url: '' });
      setRouteMws([]);
    });
  };
  const addMiddleware = (e: FormEvent) => {
    e.preventDefault();
    const options = { basicAuth: { username: mw.username, password: mw.password }, ipAllowList: { sourceRange: csv(mw.sourceRange) }, rateLimit: { average: Number(mw.average) }, stripPrefix: { prefixes: csv(mw.prefixes) } }[mw.type as 'basicAuth'] ?? {};
    void act(async () => {
      await apiFetch(`${base(id)}/objects/middleware`, { method: 'POST', json: { name: mw.name, type: mw.type, options } });
      setMw({ ...mw, name: '', username: '', password: '' });
    });
  };
  const middlewareNames = objects.filter((o) => o.kind === 'middleware').map((o) => o.name);
  const mwField = (k: 'name' | 'username' | 'password' | 'sourceRange' | 'average' | 'prefixes', type = 'text') => (
    <input className={`${inputClass} w-52`} required type={type} autoComplete="new-password" placeholder={t(`workspace.${k}`)} aria-label={t(`workspace.${k}`)} value={mw[k]} onChange={(e) => setMw({ ...mw, [k]: e.target.value })} />
  );
  const removeRoute = (o: Obj) => act(() => apiFetch(`${base(id)}/objects/${o.kind}/${o.name}`, { method: 'DELETE' }));

  return (
    <div className="space-y-3 bg-hud-surface p-4 text-sm text-hud-primary">
      <div className="flex flex-wrap items-center gap-2">
        <InstancePicker moduleId="traefik" value={id} onChange={(v) => setPicked(v ?? '')} />
        {TABS.map((x) => <button key={x} type="button" aria-pressed={tab === x} className={`border px-2 py-1 ${tab === x ? 'border-hud-accent' : 'border-transparent text-hud-muted'}`} onClick={() => setTab(x)}>{t(`workspace.tabs.${x}`)}</button>)}
        <span className="flex-1" />
        <Button disabled={busy || !id} onClick={() => void load()}>{t('workspace.refresh')}</Button>
        {isAdmin && <Button disabled={busy || !id} onClick={() => void apply()}>{t('workspace.apply')}</Button>}
        {isAdmin && status?.installed && <Button disabled={busy} onClick={() => { if (window.confirm(t('workspace.confirmUninstall'))) void act(() => apiFetch(`${base(id)}/uninstall`, { method: 'POST' })); }}>{t('workspace.uninstall')}</Button>}
      </div>
      {err && <p role="alert" className="text-hud-danger">{err}</p>}
      {!id && <p className="text-hud-muted">{t('workspace.noInstance')}</p>}

      {tab === 'overview' && status && (
        <div className="space-y-2">
          <p>{status.installed ? <>{t('workspace.health')} : {status.health ? t(`health.${status.health.status}`) : '—'}</> : t('widget.notInstalled')}</p>
          <h3 className="font-semibold">{t('workspace.published')}</h3>
          {status.published.length ? <ul>{status.published.map((p) => <li key={p.url}>{p.name} — {p.url.startsWith('http') ? <a className="underline" href={p.url} target="_blank" rel="noreferrer">{p.url}</a> : p.url}</li>)}</ul> : <p className="text-hud-muted">{t('workspace.none')}</p>}
          {!!status.certs?.length && <><h3 className="font-semibold">{t('workspace.certs')}</h3><ul>{status.certs.map((c) => <li key={c.host} className={c.days < 14 ? 'text-hud-warn' : ''}>{c.host} : {t('workspace.certDays', { days: c.days })}</li>)}</ul></>}
          {status.skipped.length > 0 && <><h3 className="font-semibold">{t('workspace.skipped')}</h3><ul className="text-hud-warn">{status.skipped.map((s) => <li key={s.name}>{s.name} : {t(`reasons.${s.reason}`)}</li>)}</ul></>}
        </div>
      )}

      {tab === 'exposure' && (exposures.length ? (
        <ul className="space-y-1">{exposures.map((x) => (
          <li key={`${x.moduleId}-${x.instanceId}-${x.exposeId}`} className="flex flex-wrap items-center gap-2">
            <label className="flex min-w-0 flex-1 items-center gap-2"><input type="checkbox" checked={x.requested} disabled={busy || !x.canManage || !canWrite} onChange={(e) => void setExposure(x, { enabled: e.target.checked })} />
              <span className="truncate">{t('workspace.expose')} {x.instanceName} ({x.moduleId}, {x.protocol})</span></label>
            {x.protocol === 'tcp' || x.protocol === 'udp' ? (
              <input className={`${inputClass} w-32`} type="number" min={1} max={65535} aria-label={t('workspace.publicPort')} placeholder={t('workspace.publicPort')} defaultValue={x.publicPort ?? ''} disabled={!x.canManage || !canWrite}
                onBlur={(e) => { const n = e.target.value ? Number(e.target.value) : null; if (n !== x.publicPort) void setExposure(x, { publicPort: n }); }} />
            ) : (
              <>
                <input className={`${inputClass} w-40`} aria-label={t('workspace.subdomain')} placeholder={t('workspace.subdomain')} defaultValue={x.subdomain ?? ''} disabled={!x.canManage || !canWrite}
                  onBlur={(e) => { if (e.target.value !== (x.subdomain ?? '')) void setExposure(x, { subdomain: e.target.value }); }} />
                <Picker all={middlewareNames} value={x.middlewares} disabled={busy || !x.canManage || !canWrite} onChange={(v) => void setExposure(x, { middlewares: v })} />
              </>
            )}
            <input className={`${inputClass} w-44`} aria-label={t('workspace.address')} placeholder={x.hostOverride ? t('workspace.address') : x.host ?? t('workspace.address')} defaultValue={x.hostOverride ?? ''} disabled={!x.canManage || !canWrite}
              onBlur={(e) => { if (e.target.value !== (x.hostOverride ?? '')) void setExposure(x, { host: e.target.value }); }} />
          </li>
        ))}</ul>
      ) : <p className="text-hud-muted">{t('workspace.none')}</p>)}

      {tab === 'routes' && (
        <div className="space-y-2">
          <ul>{objects.map((o) => (
            <li key={`${o.kind}-${o.name}`} className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate">{o.kind} · {o.name} · {(o.spec.hosts ?? o.spec.urls ?? []).join(', ') || o.spec.type}{o.spec.middlewares?.length ? ` · ${o.spec.middlewares.join(', ')}` : ''}</span>
              {canWrite && <Button disabled={busy} onClick={() => void removeRoute(o)}>{t('workspace.delete')}</Button>}
            </li>
          ))}</ul>
          {canWrite && (
            <form onSubmit={addRoute} className="flex flex-wrap gap-2">
              <input className={`${inputClass} w-32`} required pattern="[a-z][a-z0-9\-]{0,50}" placeholder={t('workspace.name')} aria-label={t('workspace.name')} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              <input className={`${inputClass} w-52`} required placeholder={t('workspace.hosts')} aria-label={t('workspace.hosts')} value={form.host} onChange={(e) => setForm({ ...form, host: e.target.value })} />
              <input className={`${inputClass} w-52`} required type="url" placeholder={t('workspace.url')} aria-label={t('workspace.url')} value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} />
              <Picker all={middlewareNames} value={routeMws} onChange={setRouteMws} />
              <Button type="submit" disabled={busy}>{t('workspace.add')}</Button>
            </form>
          )}
          {canWrite && (
            <form onSubmit={addMiddleware} className="flex flex-wrap gap-2 border-t border-hud-border pt-2">
              <select className={`${inputClass} w-52`} aria-label={t('workspace.type')} value={mw.type} onChange={(e) => setMw({ ...mw, type: e.target.value })}>
                {MIDDLEWARE_TYPES.map((x) => <option key={x} value={x}>{t(`middlewareTypes.${x}`)}</option>)}
              </select>
              {mwField('name')}
              {mw.type === 'basicAuth' && <>{mwField('username')}{mwField('password', 'password')}</>}
              {mw.type === 'ipAllowList' && mwField('sourceRange')}
              {mw.type === 'rateLimit' && mwField('average', 'number')}
              {mw.type === 'stripPrefix' && mwField('prefixes')}
              <Button type="submit" disabled={busy}>{t('workspace.addMiddleware')}</Button>
            </form>
          )}
        </div>
      )}

      {tab === 'logs' && <pre className="max-h-96 overflow-auto whitespace-pre-wrap text-xs">{lines.join('\n') || t('workspace.none')}</pre>}
    </div>
  );
}
