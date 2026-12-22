// Formulaire d'un site. Secrets jamais pré-remplis : un champ vide à l'édition conserve la valeur stockée.
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, apiDownload, ApiError, Button, HudPanel, inputClass, type SettingsProps, CredentialSourcePicker, useVaultBindings, useRunOnDraft } from '@ologicos/sdk';
import { base } from './api';
import { DataTab } from './DataTab';
import { ApiTab } from './ApiTab';
import { emptyDb, parseJson, type DbDef, type EndpointDef } from './data-types';

type Kind = 'text' | 'number' | 'secret' | 'textarea' | 'boolean' | 'select';
interface Field { key: string; kind: Kind; required?: boolean; default?: string | number | boolean; options?: string[] }
const F = (key: string, kind: Kind = 'text', o: Partial<Field> = {}): Field => ({ key, kind, ...o });

const SECTIONS: { id: string; fields: Field[] }[] = [
  { id: 'site', fields: [F('hosts'), F('isDefault', 'boolean'), F('bindAddress')] },
  { id: 'network', fields: [F('httpPort', 'number'), F('httpsPort', 'number'), F('redirectHttps', 'boolean'), F('hstsSeconds', 'number'), F('trustedProxies')] },
  { id: 'tls', fields: [F('tlsSource', 'select', { default: 'vault', options: ['vault', 'selfsigned'] }), F('certificatePem', 'textarea'), F('privateKeyPem', 'secret'), F('passphrase', 'secret')] },
  { id: 'content', fields: [F('source', 'select', { required: true }), F('rootPath'), F('indexFiles', 'text', { default: 'index.html,index.htm' }), F('defaultPage'), F('directoryListing', 'boolean'), F('spaFallback', 'boolean'), F('errorPage404'), F('errorPage403'), F('serveDotfiles', 'boolean'), F('denyGlobs', 'textarea')] },
  { id: 'http', fields: [F('compression', 'boolean', { default: true }), F('defaultCacheSeconds', 'number'), F('cacheRules', 'textarea'), F('customHeaders', 'textarea'), F('corsOrigins'), F('downloadGlobs', 'textarea'), F('maxResponseMb', 'number')] },
  { id: 'access', fields: [F('authBasic', 'boolean'), F('authToken', 'boolean'), F('authRealm'), F('authSso', 'boolean'), F('ssoPortalUrl'), F('ssoUserIds'), F('ssoGroups'), F('ssoRoles'), F('authMode', 'select', { default: 'basic', options: ['basic', 'form'] }), F('loginTemplate', 'select', { default: 'minimal', options: ['minimal', 'card', 'split', 'dark'] }), F('loginTitle'), F('loginMessage'), F('sessionHours', 'number'), F('publicGlobs', 'textarea'), F('ipAllow'), F('ipDeny'), F('rateLimitPerMin', 'number')] },
];
const DATA_FIELDS: Field[] = [
  F('tplEnabled', 'boolean'), F('tplGlobs', 'textarea'), F('tplMaxBytes', 'number'), F('tplMaxTags', 'number'),
  F('apiEnabled', 'boolean'), F('apiPrefix'), F('apiDocs', 'boolean'), F('apiRateLimitPerMin', 'number'), F('apiBodyMaxBytes', 'number'),
];
const ALL = [...SECTIONS.flatMap((s) => s.fields), ...DATA_FIELDS];
type Tab = 'site' | 'data' | 'api';
const LOGIN_FIELDS = new Set(['loginTemplate', 'loginTitle', 'loginMessage', 'sessionHours']);
const SSO_FIELDS = new Set(['ssoPortalUrl', 'ssoUserIds', 'ssoGroups', 'ssoRoles']);
const ROLES = ['admin', 'operator', 'viewer'];
interface PortalUser { id: string; email: string; displayName?: string; role: string; isActive?: boolean }
const csv = (v: string) => v.split(',').map((x) => x.trim()).filter(Boolean);
const MAX_CUSTOM = 256 * 1024;
/** Zones à hauteur naturelle : seule la fenêtre défile (une seule barre de défilement). */
const PANEL = 'shrink-0 [&>div]:overflow-visible';
const OPEN_BY_DEFAULT = new Set<string>();
const SECRETS = new Set(['privateKeyPem', 'passphrase']);

export default function Settings({ moduleId, instance, defaults, onClose }: SettingsProps) {
  const { t } = useTranslation('mod:web-server');
  const c = instance?.config ?? defaults?.config ?? {};
  const [name, setName] = useState(instance?.name ?? defaults?.name ?? '');
  const [values, setValues] = useState<Record<string, string | boolean>>(() => Object.fromEntries(
    Object.entries(c).filter(([k]) => !SECRETS.has(k)).map(([k, v]) => [k, typeof v === 'boolean' ? v : String(v)]),
  ));
  const [sources, setSources] = useState<{ ref: string; name: string; type: string }[]>([]);
  const [check, setCheck] = useState<{ ok: boolean; problems: string[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [portalGroups, setPortalGroups] = useState<{ id: string; name: string }[]>([]);
  const [portalUsers, setPortalUsers] = useState<PortalUser[] | null>(null);
  const [customHtml, setCustomHtml] = useState<string>(typeof c.loginCustomHtml === 'string' ? c.loginCustomHtml : '');
  const [preview, setPreview] = useState<string | null>(null);
  const [loginErr, setLoginErr] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('site');
  const [dataDbs, setDataDbs] = useState<DbDef[]>(() => parseJson<DbDef[]>(c.dataDatabases, []));
  const [apiDb, setApiDb] = useState<DbDef>(() => parseJson<DbDef>(c.apiDatabase, emptyDb()));
  const [endpoints, setEndpoints] = useState<EndpointDef[]>(() => parseJson<EndpointDef[]>(c.apiEndpoints, []));
  const vault = useVaultBindings(instance);
  const draftNode = useRunOnDraft();
  const node = instance ? (instance.satelliteId ?? '') : (draftNode ?? '');

  useEffect(() => {
    apiFetch<{ id: string; name: string }[]>('/api/system/groups').then((r) => setPortalGroups(Array.isArray(r) ? r : [])).catch(() => setPortalGroups([]));
  }, []);

  useEffect(() => {
    apiFetch<PortalUser[]>('/api/system/users').then((r) => setPortalUsers(Array.isArray(r) ? r : [])).catch(() => setPortalUsers([]));
  }, []);

  useEffect(() => {
    apiFetch<{ sources: { ref: string; name: string; type: string }[] }>(`${base}/sources?node=${encodeURIComponent(node)}`).then((r) => setSources(r.sources)).catch(() => setSources([]));
  }, [node]);

  const set = (k: string, v: string | boolean) => { setValues((cur) => ({ ...cur, [k]: v })); setCheck(null); };
  const valueOf = (f: Field) => values[f.key] ?? (f.default !== undefined ? (typeof f.default === 'boolean' ? f.default : String(f.default)) : f.kind === 'boolean' ? false : '');
  const tlsSource = String(valueOf(F('tlsSource')));
  const hasHttps = String(valueOf(F('httpsPort'))).trim() !== '';
  const sso = valueOf(F('authSso')) === true;
  const formMode = (valueOf(F('authBasic')) === true && String(valueOf(F('authMode'))) === 'form') || sso;
  const toggleCsv = (key: string, item: string) => { const cur = csv(String(valueOf(F(key)))); set(key, (cur.includes(item) ? cur.filter((x) => x !== item) : [...cur, item]).join(',')); };
  const invalid = !name.trim() || !String(valueOf(F('source'))).trim() || (!String(valueOf(F('httpPort'))).trim() && !hasHttps);

  const config = () => {
    const out: Record<string, unknown> = {};
    for (const f of ALL) {
      if (vault.covers(f.key)) continue;
      const v = valueOf(f);
      if (f.kind === 'boolean') { out[f.key] = v === true; continue; }
      const s = String(v);
      if (SECRETS.has(f.key)) { if (s) out[f.key] = s; continue; }
      if (f.kind === 'number') { if (s.trim()) out[f.key] = Number(s); continue; }
      if (s.trim() || instance) out[f.key] = s.trim();
    }
    out.loginCustomHtml = customHtml;
    out.dataDatabases = dataDbs.length ? JSON.stringify(dataDbs) : '';
    out.apiDatabase = valueOf(F('apiEnabled', 'boolean')) === true ? JSON.stringify(apiDb) : '';
    out.apiEndpoints = valueOf(F('apiEnabled', 'boolean')) === true && endpoints.length ? JSON.stringify(endpoints) : '';
    return out;
  };
  const describe = (e: unknown) => (e instanceof ApiError ? [e.message, ...e.details].join(' — ') : t('errors.FAILED'));
  const runCheck = async () => {
    setErr(null);
    try { setCheck(await apiFetch(`${base}/check-config`, { method: 'POST', json: { instanceId: instance?.id, node, config: { ...config(), ...vault.testPayload() } } })); } catch (e) { setErr(describe(e)); }
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (invalid || vault.incomplete) return;
    setSaving(true); setErr(null);
    try {
      const body = { name: name.trim(), config: config(), ...vault.payload() };
      if (instance) await apiFetch(`/api/instances/${instance.id}`, { method: 'PATCH', json: body });
      else await apiFetch('/api/instances', { method: 'POST', json: { moduleId, ...body } });
      onClose();
    } catch (x) { setErr(describe(x)); setSaving(false); }
  };

  const tplId = String(valueOf(F('loginTemplate')));
  const download = async () => {
    setLoginErr(null);
    try { const { blob, filename } = await apiDownload(`${base}/login-templates/${encodeURIComponent(tplId || 'minimal')}/download`); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; a.click(); URL.revokeObjectURL(a.href); } catch { setLoginErr(t('settings.login.previewFailed')); }
  };
  const upload = async (file: File | undefined) => {
    setLoginErr(null); setPreview(null);
    if (!file) return;
    if (file.size > MAX_CUSTOM) { setLoginErr(t('settings.login.tooLarge')); return; }
    setCustomHtml(await file.text()); setCheck(null);
  };
  const showPreview = async () => {
    setLoginErr(null);
    try { setPreview(await apiFetch<string>(`${base}/login-preview`, { method: 'POST', json: { template: tplId, html: customHtml || undefined, title: String(valueOf(F('loginTitle'))), message: String(valueOf(F('loginMessage'))), lang: document.documentElement.lang.startsWith('en') ? 'en' : 'fr' } })); } catch (e) { setPreview(null); setLoginErr(e instanceof ApiError && e.details[0] ? t(`errors.${e.details[0]}`, { defaultValue: t('settings.login.previewFailed') }) : t('settings.login.previewFailed')); }
  };

  const control = (f: Field) => {
    if (vault.covers(f.key)) return null;
    if (['certificatePem', 'privateKeyPem', 'passphrase'].includes(f.key) && tlsSource !== 'vault') return null;
    if (f.key === 'tlsSource' && !hasHttps) return null;
    if (LOGIN_FIELDS.has(f.key) && !formMode) return null;
    if (f.key === 'authMode' && valueOf(F('authBasic')) !== true) return null;
    if (SSO_FIELDS.has(f.key) && !sso) return null;
    if (f.key === 'authSso') {
      return <label key={f.key} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={sso} data-testid="ws-field-authSso" onChange={(e) => { set(f.key, e.target.checked); if (e.target.checked && !String(valueOf(F('ssoPortalUrl'))).trim()) set('ssoPortalUrl', window.location.origin); }} />{t('module.fields.authSso')}</label>;
    }
    if (f.key === 'ssoUserIds' || f.key === 'ssoGroups' || f.key === 'ssoRoles') {
      const chosen = csv(String(valueOf(f)));
      const items = f.key === 'ssoRoles' ? ROLES.map((r) => ({ id: r, label: t(`settings.sso.roleNames.${r}`) })) : f.key === 'ssoGroups' ? portalGroups.map((g) => ({ id: g.id, label: g.name })) : (portalUsers ?? []).filter((u) => u.isActive !== false || chosen.includes(u.id)).map((u) => ({ id: u.id, label: `${u.displayName ? `${u.displayName} — ` : ''}${u.email}` }));
      return (
        <div key={f.key} className="flex flex-col gap-1 text-sm" data-testid={`ws-field-${f.key}`}>{t(f.key === 'ssoRoles' ? 'settings.sso.roles' : f.key === 'ssoGroups' ? 'settings.sso.groups' : 'settings.sso.users')}
          {f.key === 'ssoGroups' && !items.length && <p className="text-xs text-hud-muted">{t('settings.sso.noGroups')}</p>}
          {f.key === 'ssoUserIds' && portalUsers !== null && !items.length && <p className="text-xs text-hud-muted">{t('settings.sso.noUsers')}</p>}
          <div className="flex max-h-40 flex-col gap-1 overflow-y-auto rounded-md border border-hud-border p-2">
            {items.map((i) => <label key={i.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={chosen.includes(i.id)} onChange={() => toggleCsv(f.key, i.id)} />{i.label}</label>)}
          </div>
        </div>
      );
    }
    const label = t(`module.fields.${f.key}`);
    if (f.kind === 'boolean') return <label key={f.key} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={valueOf(f) === true} onChange={(e) => set(f.key, e.target.checked)} data-testid={`ws-field-${f.key}`} />{label}</label>;
    const common = { className: inputClass, value: String(valueOf(f)), 'data-testid': `ws-field-${f.key}` };
    const keep = SECRETS.has(f.key) && instance ? t('settings.keepSecret') : '';
    return (
      <label key={f.key} className="flex flex-col gap-1 text-sm">{label}{f.required ? ' *' : ''}
        {f.key === 'source'
          ? <select {...common} onChange={(e) => set(f.key, e.target.value)}><option value="">{t('settings.pickSource')}</option>{sources.map((s) => <option key={s.ref} value={s.ref}>{s.name} ({s.type})</option>)}{String(valueOf(f)) && !sources.some((s) => s.ref === valueOf(f)) && <option value={String(valueOf(f))}>{String(valueOf(f))}</option>}</select>
          : f.kind === 'select' ? <select {...common} onChange={(e) => set(f.key, e.target.value)}>{f.options!.map((o) => <option key={o} value={o}>{t(`module.options.${f.key}.${o}`)}</option>)}</select>
            : f.kind === 'textarea' ? <textarea {...common} className={`${inputClass} h-20 font-mono text-xs`} autoComplete="off" placeholder={t(`settings.hints.${f.key}`, { defaultValue: '' })} onChange={(e) => set(f.key, e.target.value)} />
              : <input {...common} type={f.kind === 'secret' ? 'password' : f.kind === 'number' ? 'number' : 'text'} autoComplete={f.kind === 'secret' ? 'new-password' : 'off'} placeholder={keep || t(`settings.hints.${f.key}`, { defaultValue: '' })} onChange={(e) => set(f.key, e.target.value)} />}
      </label>
    );
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-3 p-1" aria-label={t('settings.title')}>
      <label className="flex flex-col gap-1 text-sm">{t('settings.name')} *
        <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} data-testid="ws-field-name" />
      </label>
      <div role="tablist" className="flex gap-1 border-b border-hud-border" data-testid="ws-settings-tabs">
        {(['site', 'data', 'api'] as Tab[]).map((k) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} data-testid={`ws-settings-tab-${k}`}
            className={`px-3 py-1 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-primary'}`}>{t(`settings.tabs.${k}`)}</button>
        ))}
      </div>
      {tab === 'data' && <DataTab enabled={valueOf(F('tplEnabled')) === true} globs={String(valueOf(F('tplGlobs')))} maxBytes={String(valueOf(F('tplMaxBytes')))} maxTags={String(valueOf(F('tplMaxTags')))} dbs={dataDbs} onField={set} onDbs={(v) => { setDataDbs(v); setCheck(null); }} />}
      {tab === 'api' && <ApiTab enabled={valueOf(F('apiEnabled')) === true} authRequired={valueOf(F('authBasic')) === true || valueOf(F('authToken')) === true || sso} prefix={String(valueOf(F('apiPrefix')))} docs={valueOf(F('apiDocs')) === true} rate={String(valueOf(F('apiRateLimitPerMin')))} bodyMax={String(valueOf(F('apiBodyMaxBytes')))} db={apiDb} endpoints={endpoints} onField={set} onDb={(v) => { setApiDb(v); setCheck(null); }} onEndpoints={(v) => { setEndpoints(v); setCheck(null); }} />}
      {tab === 'site' && SECTIONS.map((s) => (
        <HudPanel key={s.id} title={t(`settings.sections.${s.id}`)} collapsible defaultOpen={OPEN_BY_DEFAULT.has(s.id)} className={PANEL}>
          <div className="flex flex-col gap-2" data-testid={`ws-section-${s.id}`}>
          {s.id === 'tls' && hasHttps && tlsSource === 'vault' && <CredentialSourcePicker vault={vault} />}
          {s.id === 'tls' && !hasHttps && <p className="text-xs text-hud-muted">{t('settings.tlsNeedsPort')}</p>}
          {s.id === 'tls' && hasHttps && tlsSource === 'selfsigned' && <p className="text-xs text-hud-muted">{t('settings.selfSignedHint')}</p>}
          {s.id === 'content' && <p className="text-xs text-hud-muted">{t('settings.sourceHint')}</p>}
          {s.fields.map(control)}
          {s.id === 'access' && sso && <p className="text-xs text-hud-muted">{t('settings.sso.hint')}</p>}
          {s.id === 'access' && formMode && (
            <div className="flex flex-col gap-2 rounded-md border border-hud-border p-2" data-testid="ws-login-custom">
              <p className="hud-label">{t('settings.login.title')}</p>
              <p className="text-xs text-hud-muted">{t('settings.login.hint')}</p>
              <p className="text-xs text-hud-muted">{t('settings.login.vars', { vars: '{{title}} {{message}} {{error}} {{csrf}} {{next}} {{label.username}} {{label.password}} {{label.submit}}', action: '{{action}}', interpolation: { escapeValue: false } })}</p>
              {customHtml && <p className="text-xs text-hud-ok">{t('settings.login.custom', { size: `${Math.ceil(customHtml.length / 1024)} KiB` })}</p>}
              <div className="flex flex-wrap items-center gap-2">
                <Button onClick={() => void download()}>{t('settings.login.download')}</Button>
                <label className="cursor-pointer rounded-md border border-hud-border px-3 py-1 text-sm hover:border-hud-accent">{t('settings.login.upload')}
                  <input type="file" accept=".html,.htm,text/html" className="sr-only" data-testid="ws-login-upload" onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} />
                </label>
                {customHtml && <Button onClick={() => { setCustomHtml(''); setPreview(null); setCheck(null); }}>{t('settings.login.remove')}</Button>}
                <Button onClick={() => void showPreview()}>{t('settings.login.preview')}</Button>
              </div>
              {loginErr && <p className="text-sm text-hud-danger" role="alert">{loginErr}</p>}
              {preview !== null && <iframe title={t('settings.login.preview')} sandbox="" srcDoc={preview} className="h-72 w-full rounded-md border border-hud-border" />}
            </div>
          )}
          </div>
        </HudPanel>
      ))}
      <div className="flex items-center gap-2">
        <Button onClick={() => void runCheck()} disabled={invalid}>{t('settings.check')}</Button>
        {check && <span role="status" className={`text-sm ${check.ok ? 'text-hud-ok' : 'text-hud-danger'}`}>{check.ok ? t('settings.checkOk') : check.problems.map((p) => t(`errors.${p}`, { defaultValue: p })).join(' · ')}</span>}
      </div>
      {err && <p className="text-sm text-hud-danger" role="alert">{err}</p>}
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{t('settings.cancel')}</Button>
        <Button variant="primary" type="submit" disabled={invalid || saving || vault.incomplete} data-testid="ws-save">{t('settings.save')}</Button>
      </div>
    </form>
  );
}
