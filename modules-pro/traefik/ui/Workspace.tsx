import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, IconButton, InstancePicker, inputClass, useAuthRole, useInstances, type WorkspaceProps } from '@ologicos/sdk';
import { base, type Exposure, type Live, type Obj, type Status } from './api';

const TABS = ['overview', 'live', 'exposure', 'routes', 'logs'] as const;
const MIDDLEWARE_TYPES = ['basicAuth', 'redirectHttps', 'ipAllowList', 'rateLimit', 'stripPrefix', 'securityHeaders'] as const;
const csv = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

/** Sélection des middlewares définis (cases à cocher). */
function Picker({ all, value, onChange, disabled }: { all: string[]; value: string[]; onChange: (v: string[]) => void; disabled?: boolean }) {
  if (!all.length) return <span className="text-xs text-hud-muted">—</span>;
  return (
    <span className="flex flex-wrap gap-2 text-xs">{all.map((m) => (
      <label key={m} className="flex items-center gap-1"><input type="checkbox" disabled={disabled} checked={value.includes(m)} onChange={(e) => onChange(e.target.checked ? [...value, m] : value.filter((x) => x !== m))} />{m}</label>
    ))}</span>
  );
}

/** Champ avec libellé visible et aide sous la saisie : l'utilisateur sait quoi écrire sans deviner. */
function Field({ label, hint, children, className = '' }: { label: string; hint?: string; children: ReactNode; className?: string }) {
  return (
    <label className={`flex min-w-0 flex-col gap-1 text-xs text-hud-muted ${className}`}>
      <span className="font-semibold text-hud-primary">{label}</span>
      {children}
      {hint && <span>{hint}</span>}
    </label>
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
  const [live, setLive] = useState<Live | null>(null);
  const [form, setForm] = useState({ name: '', host: '', url: '' });
  const [routeMws, setRouteMws] = useState<string[]>([]);
  const [mw, setMw] = useState({ type: 'basicAuth', name: '', username: '', password: '', sourceRange: '', average: '50', prefixes: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [panel, setPanel] = useState<'route' | 'middleware' | null>(null);
  // Objet en cours de modification (le nom est son identifiant : non modifiable). `username` : identifiant d'origine d'un basicAuth.
  const [editing, setEditing] = useState<{ kind: 'router' | 'middleware'; name: string; service?: string; username?: string } | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const alertRef = useRef<HTMLParagraphElement>(null);

  // Le message d'erreur est en haut de la fenêtre : on l'amène à l'écran, sinon un formulaire en bas de page semble « ne rien faire ».
  useEffect(() => { if (err) alertRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }); }, [err]);
  const run = useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true); setErr(null); setNotice(null);
    try { await fn(); } catch (e) {
      if (!(e instanceof ApiError)) setErr(String(e));
      else {
        const m = /^invalid_input(?:: (\w+))?/.exec(e.message);
        setErr(m ? t('errors.invalid_input', { field: m[1] ? t(`workspace.${m[1]}`, { defaultValue: m[1] }) : '' }) : t(`errors.${e.message}`, { defaultValue: e.message }));
      }
    }
    setBusy(false);
  }, [t]);
  const load = useCallback(() => (id ? run(async () => {
    setStatus(await apiFetch<Status>(`${base(id)}/status`));
    if (tab === 'live') setLive(await apiFetch<Live>(`${base(id)}/live`));
    if (tab === 'exposure') setExposures(await apiFetch<Exposure[]>('/api/exposure'));
    if (tab === 'routes' || tab === 'exposure') setObjects((await apiFetch<{ objects: Obj[] }>(`${base(id)}/objects`)).objects);
    if (tab === 'logs' && canWrite) setLines((await apiFetch<{ lines: string[] }>(`${base(id)}/logs`)).lines);
  }) : undefined), [id, tab, canWrite, run]);
  useEffect(() => { void load(); }, [load]);

  const external = status?.external === true;
  const tabs = TABS.filter((x) => (x === 'live' ? external : x === 'logs' ? status?.logs !== false : x === 'overview' || status?.publishing !== false));
  useEffect(() => { if (status && !tabs.includes(tab)) setTab('overview'); }, [status, tab, tabs]);

  const act = (fn: () => Promise<unknown>) => run(fn).then(load);
  // Après un opt-in ou une route, la configuration déjà installée est repoussée par le job ; l'admin peut l'appliquer tout de suite.
  const apply = () => act(() => apiFetch(`${base(id)}/apply`, { method: 'POST' }));
  const setExposure = (x: Exposure, patch: object) => act(() => apiFetch(`/api/exposure/${x.moduleId}/${x.instanceId}/${x.exposeId}`, {
    method: 'PUT', json: { enabled: x.requested, subdomain: x.subdomain, domain: x.domain, tls: x.tls, middlewares: x.middlewares, host: x.hostOverride, publicPort: x.publicPort, ...patch },
  }));
  const closePanel = () => {
    setPanel(null); setEditing(null); setForm({ name: '', host: '', url: '' }); setRouteMws([]);
    setMw({ type: 'basicAuth', name: '', username: '', password: '', sourceRange: '', average: '50', prefixes: '' });
  };
  const togglePanel = (k: 'route' | 'middleware') => { const same = panel === k && !editing; closePanel(); if (!same) setPanel(k); };
  const editRoute = (o: Obj) => {
    closePanel();
    setForm({ name: o.name, host: (o.spec.hosts ?? []).join(', '), url: (services.find((x) => x.name === o.spec.service)?.spec.urls ?? []).join(', ') });
    setRouteMws(o.spec.middlewares ?? []);
    setEditing({ kind: 'router', name: o.name, service: o.spec.service }); setPanel('route');
  };
  const editMiddleware = (o: Obj) => {
    closePanel();
    const op = (o.spec.options ?? {}) as Record<string, unknown>;
    const arr = (k: string) => (Array.isArray(op[k]) ? (op[k] as string[]).join(', ') : '');
    setMw({ type: o.spec.type ?? 'basicAuth', name: o.name, username: String(op.username ?? ''), password: '', sourceRange: arr('sourceRange'), average: String(op.average ?? 50), prefixes: arr('prefixes') });
    setEditing({ kind: 'middleware', name: o.name, username: typeof op.username === 'string' ? op.username : undefined }); setPanel('middleware');
  };
  const summary = (o: Obj) => {
    const op = (o.spec.options ?? {}) as Record<string, unknown>;
    const list = (k: string) => (Array.isArray(op[k]) ? (op[k] as string[]).join(', ') : '');
    switch (o.spec.type) {
      case 'basicAuth': return t('workspace.summary.basicAuth', { user: String(op.username ?? '') });
      case 'ipAllowList': return t('workspace.summary.ipAllowList', { list: list('sourceRange') });
      case 'rateLimit': return t('workspace.summary.rateLimit', { average: String(op.average ?? ''), burst: String(op.burst ?? op.average ?? '') });
      case 'stripPrefix': return t('workspace.summary.stripPrefix', { list: list('prefixes') });
      default: return t(`workspace.summary.${o.spec.type}`, { defaultValue: '—' });
    }
  };
  const addRoute = (e: FormEvent) => {
    e.preventDefault();
    void act(async () => {
      const service = editing?.service ?? form.name;
      await apiFetch(`${base(id)}/objects/service`, { method: 'POST', json: { name: service, urls: csv(form.url) } });
      await apiFetch(`${base(id)}/objects/router`, { method: 'POST', json: { name: form.name, hosts: csv(form.host), service, middlewares: routeMws } });
      closePanel();
    });
  };
  const addMiddleware = (e: FormEvent) => {
    e.preventDefault();
    const options = { basicAuth: { username: mw.username, password: mw.password }, ipAllowList: { sourceRange: csv(mw.sourceRange) }, rateLimit: { average: Number(mw.average) }, stripPrefix: { prefixes: csv(mw.prefixes) } }[mw.type as 'basicAuth'] ?? {};
    void act(async () => {
      await apiFetch(`${base(id)}/objects/middleware`, { method: 'POST', json: { name: mw.name, type: mw.type, options } });
      closePanel();
      setNotice(t('workspace.middlewareSaved'));
    });
  };
  const middlewareNames = objects.filter((o) => o.kind === 'middleware').map((o) => o.name);
  const mwField = (k: 'name' | 'username' | 'password' | 'sourceRange' | 'average' | 'prefixes', type = 'text', hint?: string) => (
    <Field className="min-w-[11rem] flex-1" label={t(`workspace.${k}`)} hint={k === 'password' && editing?.username !== undefined ? t('workspace.passwordKeep') : hint}>
      <input className={inputClass} required={!(k === 'password' && editing?.username !== undefined && editing.username === mw.username)} type={type} autoComplete="new-password" {...(k === 'name' ? { pattern: '[a-z][a-z0-9\\-]{0,50}', disabled: !!editing } : {})} {...(k === 'password' ? { minLength: 12, maxLength: 128 } : {})} value={mw[k]} onChange={(e) => setMw({ ...mw, [k]: e.target.value })} />
    </Field>
  );
  const routers = objects.filter((o) => o.kind === 'router');
  const services = objects.filter((o) => o.kind === 'service');
  const middlewares = objects.filter((o) => o.kind === 'middleware');
  const orphans = services.filter((sv) => !routers.some((r) => r.spec.service === sv.name));
  // Supprimer une route retire aussi son service quand plus aucune autre route ne l'utilise.
  const removeRoute = (o: Obj) => act(async () => {
    await apiFetch(`${base(id)}/objects/${o.kind}/${o.name}`, { method: 'DELETE' });
    const sv = o.kind === 'router' ? o.spec.service : null;
    if (sv && !routers.some((r) => r.name !== o.name && r.spec.service === sv)) await apiFetch(`${base(id)}/objects/service/${sv}`, { method: 'DELETE' });
  });

  return (
    <div className="space-y-3 bg-hud-surface p-4 text-sm text-hud-primary">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-hud-primary">{t('workspace.title')}</h2>
        <div className="w-60"><InstancePicker moduleId="traefik" value={id} onChange={(v) => { setStatus(null); setLive(null); setPicked(v ?? ''); }} /></div>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-b border-hud-border pb-1">
        <div role="tablist" className="flex gap-1">
          {tabs.map((x) => <button key={x} type="button" role="tab" aria-selected={tab === x} className={`px-3 py-1.5 text-sm ${tab === x ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted'}`} onClick={() => setTab(x)}>{t(`workspace.tabs.${x}`)}</button>)}
        </div>
        <span className="flex-1" />
        {status?.dashboardUrl && <a href={status.dashboardUrl} target="_blank" rel="noreferrer" className="inline-flex items-center justify-center rounded-md border border-hud-accent px-3 py-1.5 text-sm font-medium hover:shadow-hud-glow">{t('workspace.dashboard')}</a>}
        <Button disabled={busy || !id} onClick={() => void load()}>{t('workspace.refresh')}</Button>
        {isAdmin && status?.publishing !== false && <Button disabled={busy || !id} onClick={() => void apply()}>{t(external ? 'workspace.publish' : 'workspace.apply')}</Button>}
        {isAdmin && status?.installed && <Button disabled={busy} onClick={() => { if (window.confirm(t(external ? 'workspace.confirmUnpublish' : 'workspace.confirmUninstall'))) void act(() => apiFetch(`${base(id)}/uninstall`, { method: 'POST' })); }}>{t(external ? 'workspace.unpublish' : 'workspace.uninstall')}</Button>}
      </div>
      {err && <p ref={alertRef} role="alert" className="text-hud-danger">{err}</p>}
      {notice && <p role="status" className="text-hud-ok">{notice}</p>}
      {!id && <p className="text-hud-muted">{t('workspace.noInstance')}</p>}

      {tab === 'overview' && status && (
        <div className="space-y-2">
          <p>{status.installed || external ? <>{t('workspace.health')} : {status.health ? t(`health.${status.health.status}`) : '—'}</> : t('widget.notInstalled')}</p>
          {!status.publishing && <p className="text-hud-muted">{t('workspace.monitorOnly')}</p>}
          <h3 className="font-semibold">{t('workspace.published')}</h3>
          {status.published.length ? <ul>{status.published.map((p) => <li key={p.url}>{p.name} — {p.url.startsWith('http') ? <a className="underline" href={p.url} target="_blank" rel="noreferrer">{p.url}</a> : p.url}</li>)}</ul> : <p className="text-hud-muted">{t('workspace.none')}</p>}
          {!!status.certs?.length && <><h3 className="font-semibold">{t('workspace.certs')}</h3><ul>{status.certs.map((c) => <li key={c.host} className={c.days < 14 ? 'text-hud-warn' : ''}>{c.host} : {t('workspace.certDays', { days: c.days })}</li>)}</ul></>}
          {status.skipped.length > 0 && <><h3 className="font-semibold">{t('workspace.skipped')}</h3><ul className="text-hud-warn">{status.skipped.map((s) => <li key={s.name}>{s.name} : {t(`reasons.${s.reason}`)}</li>)}</ul></>}
        </div>
      )}

      {tab === 'live' && live && (
        <div className="space-y-2">
          <h3 className="font-semibold">{t('workspace.liveRouters')}</h3>
          <ul>{live.routers.map((r) => <li key={`${r.protocol}-${r.name}`} className={`break-all ${r.status === 'enabled' ? '' : 'text-hud-warn'}`}>{r.name} — {r.rule}</li>)}</ul>
          <h3 className="font-semibold">{t('workspace.liveServices')}</h3>
          <ul>{live.services.map((s) => <li key={s.name} className="break-all">{s.name} — {s.urls.join(', ') || '—'}</li>)}</ul>
        </div>
      )}

      {tab === 'exposure' && (
        <div className="space-y-3">
          <p className="text-hud-muted">{t('workspace.help.exposure')}</p>
          {exposures.length ? (
            <ul className="space-y-3">{exposures.map((x) => {
              const disabled = busy || !x.canManage || !canWrite;
              const key = `${x.moduleId}-${x.instanceId}-${x.exposeId}`;
              const expanded = open.has(key);
              const url = status?.published.find((p) => p.name.startsWith(x.instanceName))?.url;
              return (
                <li key={key} className="border border-hud-border">
                  <div className="flex flex-wrap items-center gap-2 p-2">
                    <input type="checkbox" aria-label={`${t('workspace.expose')} ${x.instanceName}`} checked={x.requested} disabled={disabled} onChange={(e) => void setExposure(x, { enabled: e.target.checked })} />
                    <button type="button" aria-expanded={expanded} aria-label={t(expanded ? 'workspace.collapse' : 'workspace.expand')} className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      onClick={() => setOpen((cur) => { const n = new Set(cur); if (n.has(key)) n.delete(key); else n.add(key); return n; })}>
                      <span aria-hidden className="w-3 text-hud-accent">{expanded ? '▾' : '▸'}</span>
                      <span className="font-semibold">{x.instanceName}</span>
                      <span className="text-xs text-hud-muted">({x.moduleId}, {x.protocol})</span>
                      <span className={`min-w-0 flex-1 truncate text-xs ${x.requested ? 'text-hud-ok' : 'text-hud-muted'}`}>{x.requested ? (url ?? '') : t('workspace.inactive')}</span>
                    </button>
                  </div>
                  {expanded && <div className="grid gap-3 border-t border-hud-border p-3 sm:grid-cols-2">
                    {x.protocol === 'tcp' || x.protocol === 'udp' ? (
                      <Field label={t('workspace.publicPort')} hint={t('workspace.publicPortHint')}>
                        <input className={inputClass} type="number" min={1} max={65535} defaultValue={x.publicPort ?? ''} disabled={disabled}
                          onBlur={(e) => { const n = e.target.value ? Number(e.target.value) : null; if (n !== x.publicPort) void setExposure(x, { publicPort: n }); }} />
                      </Field>
                    ) : (
                      <>
                        <Field label={t('workspace.subdomain')} hint={t('workspace.subdomainHint')}>
                          <input className={inputClass} defaultValue={x.subdomain ?? ''} disabled={disabled}
                            onBlur={(e) => { if (e.target.value !== (x.subdomain ?? '')) void setExposure(x, { subdomain: e.target.value }); }} />
                        </Field>
                        {(status?.domains.length ?? 0) > 1 && (
                          <Field label={t('workspace.domain')} hint={t('workspace.domainHint')}>
                            <select className={inputClass} value={x.domain ?? ''} disabled={disabled} onChange={(e) => void setExposure(x, { domain: e.target.value || null })}>
                              <option value="">{t('workspace.domainDefault')} ({status?.domains[0]})</option>
                              {status?.domains.slice(1).map((dom) => <option key={dom} value={dom}>{dom}</option>)}
                            </select>
                          </Field>
                        )}
                        <div className="flex min-w-0 flex-col gap-1 text-xs text-hud-muted">
                          <span className="font-semibold text-hud-primary">{t('workspace.middlewares')}</span>
                          <Picker all={middlewareNames} value={x.middlewares} disabled={disabled} onChange={(v) => void setExposure(x, { middlewares: v })} />
                          <span>{t('workspace.middlewaresHint')}</span>
                        </div>
                      </>
                    )}
                    <Field label={t('workspace.address')} hint={t('workspace.addressHint')}>
                      <input className={inputClass} placeholder={x.host ?? ''} defaultValue={x.hostOverride ?? ''} disabled={disabled}
                        onBlur={(e) => { if (e.target.value !== (x.hostOverride ?? '')) void setExposure(x, { host: e.target.value }); }} />
                      {x.requested && !x.host && <span role="alert" className="text-hud-warn">{t('workspace.addressMissing')}</span>}
                    </Field>
                  </div>}
                </li>
              );
            })}</ul>
          ) : <p className="text-hud-muted">{t('workspace.none')}</p>}
        </div>
      )}

      {tab === 'routes' && (
        <div className="space-y-8 pb-4">
          <div className="flex flex-wrap items-center gap-2">
            <p className="min-w-0 flex-1 text-hud-muted">{t('workspace.help.routes')}</p>
            {canWrite && <>
              <Button disabled={busy} onClick={() => togglePanel('route')}>{t('workspace.newRoute')}</Button>
              <Button disabled={busy} onClick={() => togglePanel('middleware')}>{t('workspace.newMiddleware')}</Button>
            </>}
          </div>

          {canWrite && panel === 'route' && (
            <form onSubmit={addRoute} className="space-y-3 border border-hud-accent p-3">
              <h3 className="font-semibold">{t(editing ? 'workspace.editRoute' : 'workspace.routeForm')}</h3>
              <div className="flex flex-wrap items-start gap-3">
                <Field className="min-w-[10rem] flex-1" label={t('workspace.name')} hint={t('workspace.nameHint')}>
                  <input className={inputClass} required disabled={!!editing} pattern="[a-z][a-z0-9\-]{0,50}" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                </Field>
                <Field className="min-w-[12rem] flex-1" label={t('workspace.hosts')} hint={t('workspace.hostsHint')}>
                  <input className={inputClass} required placeholder="nas.maison.lan" value={form.host} onChange={(e) => setForm({ ...form, host: e.target.value })} />
                </Field>
                <Field className="min-w-[14rem] flex-1" label={t('workspace.url')} hint={t('workspace.urlHint')}>
                  <input className={inputClass} required placeholder="http://192.168.1.20:8080" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} />
                </Field>
                <div className="flex min-w-[10rem] flex-col gap-1 text-xs text-hud-muted">
                  <span className="font-semibold text-hud-primary">{t('workspace.middlewares')}</span>
                  <Picker all={middlewareNames} value={routeMws} onChange={setRouteMws} />
                  <span>{t('workspace.middlewaresHint')}</span>
                </div>
              </div>
              <div className="flex gap-2"><Button type="submit" disabled={busy}>{t(editing ? 'workspace.save' : 'workspace.add')}</Button><Button type="button" disabled={busy} onClick={closePanel}>{t('workspace.cancel')}</Button></div>
            </form>
          )}
          {canWrite && panel === 'middleware' && (
            <form onSubmit={addMiddleware} className="space-y-3 border border-hud-accent p-3">
              <h3 className="font-semibold">{t(editing ? 'workspace.editMiddleware' : 'workspace.middlewareForm')}</h3>
              <p className="text-xs text-hud-muted">{t('workspace.help.middleware')}</p>
              <div className="flex flex-wrap items-start gap-3">
                <Field className="min-w-[12rem] flex-1" label={t('workspace.type')}>
                  <select className={inputClass} value={mw.type} onChange={(e) => setMw({ ...mw, type: e.target.value })}>
                    {MIDDLEWARE_TYPES.map((x) => <option key={x} value={x}>{t(`middlewareTypes.${x}`)}</option>)}
                  </select>
                </Field>
                {mwField('name', 'text', `${t('workspace.middlewareNameHint')} ${t('workspace.middlewareNameFormat')}`)}
                {mw.type === 'basicAuth' && <>{mwField('username')}{mwField('password', 'password', t('workspace.passwordHint'))}</>}
                {mw.type === 'ipAllowList' && mwField('sourceRange')}
                {mw.type === 'rateLimit' && mwField('average', 'number')}
                {mw.type === 'stripPrefix' && mwField('prefixes')}
              </div>
              <div className="flex gap-2"><Button type="submit" disabled={busy}>{t(editing ? 'workspace.save' : 'workspace.addMiddleware')}</Button><Button type="button" disabled={busy} onClick={closePanel}>{t('workspace.cancel')}</Button></div>
            </form>
          )}

          <section className="space-y-3">
            <h3 className="font-semibold">{t('workspace.routesTitle')}</h3>
            {routers.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="text-xs uppercase text-hud-muted"><tr>
                    <th className="px-2 py-1">{t('workspace.name')}</th><th className="px-2 py-1">{t('workspace.hosts')}</th><th className="px-2 py-1">{t('workspace.url')}</th><th className="px-2 py-1">{t('workspace.middlewares')}</th>
                    {canWrite && <th className="px-2 py-1 text-right">{t('workspace.actions')}</th>}
                  </tr></thead>
                  <tbody>{routers.map((o) => (
                    <tr key={o.name} className="border-t border-hud-border align-top">
                      <td className="px-2 py-1 font-semibold">{o.name}</td>
                      <td className="break-all px-2 py-1 text-hud-accent">{(o.spec.hosts ?? []).join(', ')}</td>
                      <td className="break-all px-2 py-1 text-xs text-hud-muted">{services.find((x) => x.name === o.spec.service)?.spec.urls?.join(', ') ?? o.spec.service}</td>
                      <td className="px-2 py-1"><span className="flex flex-wrap gap-1 text-xs">{o.spec.middlewares?.length ? o.spec.middlewares.map((m) => <span key={m} className="border border-hud-border px-2">{m}</span>) : <span className="text-hud-muted">—</span>}</span></td>
                      {canWrite && <td className="px-2 py-1"><div className="flex items-center justify-end gap-1">
                        <IconButton icon="edit" label={`${t('workspace.edit')} ${o.name}`} disabled={busy} onClick={() => editRoute(o)} />
                        <IconButton icon="trash" label={`${t('workspace.delete')} ${o.name}`} disabled={busy} onClick={() => void removeRoute(o)} />
                      </div></td>}
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            ) : <p className="text-hud-muted">{t('workspace.none')}</p>}
            {orphans.length > 0 && (
              <ul className="space-y-1 text-xs text-hud-muted">{orphans.map((o) => (
                <li key={o.name} className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate">{t('workspace.kinds.service')} {o.name} · {o.spec.urls?.join(', ')}</span>
                  {canWrite && <IconButton icon="trash" label={`${t('workspace.delete')} ${o.name}`} disabled={busy} onClick={() => void removeRoute(o)} />}</li>
              ))}</ul>
            )}
          </section>

          <section className="space-y-3">
            <h3 className="font-semibold">{t('workspace.middlewaresTitle')}</h3>
            {middlewares.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="text-xs uppercase text-hud-muted"><tr>
                    <th className="px-2 py-1">{t('workspace.name')}</th><th className="px-2 py-1">{t('workspace.type')}</th><th className="px-2 py-1">{t('workspace.config')}</th>
                    {canWrite && <th className="px-2 py-1 text-right">{t('workspace.actions')}</th>}
                  </tr></thead>
                  <tbody>{middlewares.map((o) => (
                    <tr key={o.name} className="border-t border-hud-border align-top">
                      <td className="px-2 py-1 font-semibold">{o.name}</td>
                      <td className="px-2 py-1">{t(`middlewareTypes.${o.spec.type}`, { defaultValue: o.spec.type })}</td>
                      <td className="break-all px-2 py-1 text-xs text-hud-muted">{summary(o)}</td>
                      {canWrite && <td className="px-2 py-1"><div className="flex items-center justify-end gap-1">
                        <IconButton icon="edit" label={`${t('workspace.edit')} ${o.name}`} disabled={busy} onClick={() => editMiddleware(o)} />
                        <IconButton icon="trash" label={`${t('workspace.delete')} ${o.name}`} disabled={busy} onClick={() => void removeRoute(o)} />
                      </div></td>}
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            ) : <p className="text-hud-muted">{t('workspace.none')}</p>}
          </section>
        </div>
      )}

      {tab === 'logs' && <pre className="max-h-96 overflow-auto whitespace-pre-wrap text-xs">{lines.join('\n') || t('workspace.none')}</pre>}
    </div>
  );
}
