import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Button, inputClass, Modal } from '../../components/ui';
import { ApiError, apiFetch } from '../../auth/session';
import { useLicense } from '../../store/license';
import { Field, Notice } from './shared';
import { useIdentityActions, useIdentityProviders, type GroupMapping, type IdentityBody, type IdentityProvider, type IdpType, type TestResult } from './identityApi';

type Cfg = Record<string, string | boolean | number | undefined>;
type Preset = 'ad' | 'openldap' | 'custom';
const PRESETS: Record<Exclude<Preset, 'custom'>, Cfg> = {
  ad: { userFilter: '(&(objectCategory=person)(objectClass=user)(|(sAMAccountName={username})(userPrincipalName={username})))', usernameAttr: 'sAMAccountName', emailAttr: 'mail', nameAttr: 'displayName', groupMode: 'memberOf', groupAttr: 'memberOf' },
  openldap: { userFilter: '(&(objectClass=inetOrgPerson)(uid={username}))', usernameAttr: 'uid', emailAttr: 'mail', nameAttr: 'cn', groupMode: 'search', groupFilter: '(&(objectClass=groupOfNames)(member={dn}))' },
};
type GroupRef = { id: string; name: string };

/** Message traduit d'une erreur serveur (codes uniquement). */
function useErr() {
  const { t } = useTranslation();
  return (e: unknown) => {
    const code = e instanceof ApiError ? (e.code === 'bad_request' ? e.message : (e.code ?? e.message)) : 'generic';
    return t(`system.identity.errors.${code}`, { defaultValue: t('system.identity.errors.generic') });
  };
}

function Check({ label, hint, checked, onChange, id }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; id: string }) {
  return (
    <label className="flex items-start gap-2 text-sm" data-testid={id}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 accent-[var(--hud-accent)]" />
      <span>{label}{hint && <span className="block text-xs text-hud-muted">{hint}</span>}</span>
    </label>
  );
}

function ProviderForm({ initial, type, onClose }: { initial?: IdentityProvider; type: IdpType; onClose: () => void }) {
  const { t } = useTranslation();
  const err = useErr();
  const actions = useIdentityActions();
  const { data: groups = [] } = useQuery({ queryKey: ['system-groups'], queryFn: () => apiFetch<GroupRef[]>('/api/system/groups') });
  const [name, setName] = useState(initial?.name ?? '');
  const [cfg, setCfg] = useState<Cfg>(initial?.config ?? (type === 'ldap' ? { ...PRESETS.ad, startTls: false, tlsRejectUnauthorized: true } : { clientAuth: 'basic', groupsClaim: 'groups' }));
  const [secret, setSecret] = useState('');
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [autoCreate, setAutoCreate] = useState(initial?.autoCreate ?? true);
  const [allowAdmin, setAllowAdmin] = useState(initial?.allowAdminMapping ?? false);
  const [defaultRole, setDefaultRole] = useState<'viewer' | 'operator'>(initial?.defaultRole ?? 'viewer');
  const [defaultGroupIds, setDefaultGroupIds] = useState<string[]>(initial?.defaultGroupIds ?? []);
  const [mappings, setMappings] = useState<GroupMapping[]>(initial?.groupMappings ?? []);
  const [testUser, setTestUser] = useState('');
  const [result, setResult] = useState<TestResult | null>(null);
  const set = (k: string, v: string | boolean | number) => setCfg((p) => ({ ...p, [k]: v }));
  const str = (k: string) => String(cfg[k] ?? '');
  const secretKey = type === 'ldap' ? 'bindPassword' : 'clientSecret';
  const hasSecret = !!initial?.secrets?.[secretKey];
  const body = (): IdentityBody => ({ ...(initial ? {} : { type }), name: name.trim(), enabled, autoCreate, allowAdminMapping: allowAdmin, defaultRole, defaultGroupIds, groupMappings: mappings.filter((m) => m.match.trim() && (m.role || m.groupId)), config: cfg, ...(secret ? { secret } : {}) });
  const save = () => (initial ? actions.update.mutateAsync({ id: initial.id, body: body() }) : actions.create.mutateAsync(body())).then(onClose, () => undefined);
  const runTest = () => actions.test.mutateAsync({ id: initial?.id, body: { ...body(), type, ...(testUser ? { testUsername: testUser.trim() } : {}) } }).then(setResult, () => setResult({ ok: false, code: 'generic' }));
  const valid = name.trim().length > 0 && (type === 'ldap' ? str('url') && str('bindDn') && str('baseDn') && (initial || secret) : str('issuer') && str('clientId'));
  const txt = (k: string, extra: { hint?: string; placeholder?: string; mono?: boolean } = {}) => (
    <Field label={t(`system.identity.f.${k}`)} hint={extra.hint}><input className={`${inputClass} ${extra.mono ? 'font-mono text-xs' : ''}`} value={str(k)} placeholder={extra.placeholder} onChange={(e) => set(k, e.target.value)} autoComplete="off" /></Field>
  );
  return (
    <Modal wide title={initial ? t('system.identity.editTitle', { name: initial.name }) : t(`system.identity.createTitle.${type}`)} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (valid) void save(); }}>
        <Field label={t('system.identity.name')}><input className={inputClass} required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        {type === 'ldap' ? (<>
          <Field label={t('system.identity.preset')}>
            <select className={inputClass} defaultValue="" onChange={(e) => { const p = e.target.value as Preset; if (p !== 'custom' && p in PRESETS) setCfg((c) => ({ ...c, ...PRESETS[p] })); }}>
              <option value="" disabled>{t('system.identity.presetPick')}</option><option value="ad">{t('system.identity.presets.ad')}</option><option value="openldap">{t('system.identity.presets.openldap')}</option><option value="custom">{t('system.identity.presets.custom')}</option>
            </select>
          </Field>
          {txt('url', { placeholder: 'ldaps://dc01.example.com:636', mono: true })}
          <div className="grid grid-cols-2 gap-3">
            <Check id="ldap-starttls" label={t('system.identity.f.startTls')} checked={cfg.startTls === true} onChange={(v) => set('startTls', v)} />
            <Check id="ldap-tlsverify" label={t('system.identity.f.tlsRejectUnauthorized')} checked={cfg.tlsRejectUnauthorized !== false} onChange={(v) => set('tlsRejectUnauthorized', v)} />
          </div>
          <Field label={t('system.identity.f.caCert')} hint={t('system.identity.f.caCertHint')}><textarea className={`${inputClass} font-mono text-xs`} rows={3} value={str('caCert')} onChange={(e) => set('caCert', e.target.value)} /></Field>
          {txt('bindDn', { mono: true })}
          <Field label={t('system.identity.f.bindPassword')} hint={hasSecret ? t('system.identity.secretKeep') : undefined}>
            <input type="password" className={inputClass} value={secret} placeholder={hasSecret ? '********' : ''} autoComplete="new-password" onChange={(e) => setSecret(e.target.value)} /></Field>
          {txt('baseDn', { mono: true })}
          {txt('userFilter', { hint: t('system.identity.f.userFilterHint'), mono: true })}
          <div className="grid grid-cols-3 gap-3">{txt('usernameAttr')}{txt('emailAttr')}{txt('nameAttr')}</div>
          <Field label={t('system.identity.f.groupMode')}>
            <select className={inputClass} value={str('groupMode') || 'memberOf'} onChange={(e) => set('groupMode', e.target.value)}>{['memberOf', 'search', 'none'].map((m) => <option key={m} value={m}>{t(`system.identity.groupModes.${m}`)}</option>)}</select></Field>
          {(str('groupMode') || 'memberOf') === 'memberOf' && txt('groupAttr')}
          {str('groupMode') === 'search' && (<>{txt('groupBaseDn', { mono: true })}{txt('groupFilter', { mono: true })}</>)}
        </>) : (<>
          {txt('issuer', { placeholder: 'https://login.example.com/realms/main', mono: true })}
          <div className="rounded-md border border-hud-border bg-hud-bg/40 p-2 text-xs" data-testid="oidc-redirect">
            <span className="hud-label">{t('system.identity.redirectUri')}</span>
            <code className="block break-all">{`${(str('redirectBase') || window.location.origin).replace(/\/+$/, '')}/api/auth/oidc/${initial?.id ?? '<id>'}/callback`}</code>
            <span className="text-hud-muted">{t('system.identity.redirectHint')}</span>
          </div>
          {txt('clientId')}
          <Field label={t('system.identity.f.clientSecret')} hint={hasSecret ? t('system.identity.secretKeep') : t('system.identity.f.clientSecretHint')}>
            <input type="password" className={inputClass} value={secret} placeholder={hasSecret ? '********' : ''} autoComplete="new-password" onChange={(e) => setSecret(e.target.value)} /></Field>
          <Field label={t('system.identity.f.clientAuth')}><select className={inputClass} value={str('clientAuth') || 'basic'} onChange={(e) => set('clientAuth', e.target.value)}><option value="basic">client_secret_basic</option><option value="post">client_secret_post</option></select></Field>
          {txt('scopes', { placeholder: 'openid profile email' })}
          <div className="grid grid-cols-2 gap-3">{txt('groupsClaim')}{txt('emailClaim', { placeholder: 'email' })}{txt('nameClaim', { placeholder: 'name' })}{txt('usernameClaim', { placeholder: 'preferred_username' })}</div>
          {txt('redirectBase', { hint: t('system.identity.f.redirectBaseHint'), mono: true })}
          <Check id="oidc-allowhttp" label={t('system.identity.f.allowHttp')} hint={t('system.identity.f.allowHttpHint')} checked={cfg.allowHttp === true} onChange={(v) => set('allowHttp', v)} />
        </>)}

        <fieldset className="flex flex-col gap-3 rounded-md border border-hud-border p-3">
          <legend className="hud-label px-1">{t('system.identity.provisioning')}</legend>
          <Check id="idp-enabled" label={t('system.identity.enabled')} checked={enabled} onChange={setEnabled} />
          <Check id="idp-autocreate" label={t('system.identity.autoCreate')} hint={t('system.identity.autoCreateHint')} checked={autoCreate} onChange={setAutoCreate} />
          <Field label={t('system.identity.defaultRole')} hint={t('system.identity.defaultRoleHint')}>
            <select className={inputClass} value={defaultRole} onChange={(e) => setDefaultRole(e.target.value as 'viewer' | 'operator')}><option value="viewer">{t('prefs.roles.viewer')}</option><option value="operator">{t('prefs.roles.operator')}</option></select></Field>
          {groups.length > 0 && (
            <fieldset className="flex flex-col gap-1"><legend className="hud-label mb-1">{t('system.identity.defaultGroups')}</legend>
              {groups.map((g) => <label key={g.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={defaultGroupIds.includes(g.id)} onChange={(e) => setDefaultGroupIds((p) => (e.target.checked ? [...p, g.id] : p.filter((x) => x !== g.id)))} className="accent-[var(--hud-accent)]" />{g.name}</label>)}</fieldset>
          )}
          <div className="flex flex-col gap-2" data-testid="idp-mappings">
            <span className="hud-label">{t('system.identity.mappings')}</span>
            <p className="text-xs text-hud-muted">{t('system.identity.mappingsHint')}</p>
            {mappings.map((m, i) => (
              <div key={i} className="grid grid-cols-[1fr_8rem_9rem_auto] gap-2">
                <input aria-label={t('system.identity.mapMatch')} className={inputClass} placeholder={t('system.identity.mapMatch')} value={m.match} onChange={(e) => setMappings((p) => p.map((x, j) => (j === i ? { ...x, match: e.target.value } : x)))} />
                <select aria-label={t('system.identity.mapRole')} className={inputClass} value={m.role ?? ''} onChange={(e) => setMappings((p) => p.map((x, j) => (j === i ? { ...x, role: (e.target.value || undefined) as GroupMapping['role'] } : x)))}>
                  <option value="">{t('system.identity.mapNoRole')}</option><option value="viewer">{t('prefs.roles.viewer')}</option><option value="operator">{t('prefs.roles.operator')}</option>{allowAdmin && <option value="admin">{t('prefs.roles.admin')}</option>}</select>
                <select aria-label={t('system.identity.mapGroup')} className={inputClass} value={m.groupId ?? ''} onChange={(e) => setMappings((p) => p.map((x, j) => (j === i ? { ...x, groupId: e.target.value || undefined } : x)))}>
                  <option value="">{t('system.identity.mapNoGroup')}</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select>
                <Button type="button" onClick={() => setMappings((p) => p.filter((_, j) => j !== i))}>{t('common.delete')}</Button>
              </div>
            ))}
            <div><Button type="button" onClick={() => setMappings((p) => [...p, { match: '', role: 'viewer' }])}>{t('system.identity.addMapping')}</Button></div>
          </div>
          <Check id="idp-allowadmin" label={t('system.identity.allowAdmin')} hint={t('system.identity.allowAdminHint')} checked={allowAdmin} onChange={setAllowAdmin} />
        </fieldset>

        <div className="flex flex-wrap items-end gap-2">
          {type === 'ldap' && <div className="min-w-48 flex-1"><Field label={t('system.identity.testUser')}><input className={inputClass} value={testUser} onChange={(e) => setTestUser(e.target.value)} autoComplete="off" /></Field></div>}
          <Button type="button" onClick={() => void runTest()} disabled={actions.test.isPending}>{t('system.identity.test')}</Button>
        </div>
        {result && (result.ok
          ? <Notice kind="ok">{t('system.identity.testOk')}{result.userFound === true && ` · ${t('system.identity.userFound')}`}{result.userFound === false && ` · ${t('system.identity.userNotFound')}`}{result.ambiguous && ` · ${t('system.identity.userAmbiguous')}`}</Notice>
          : <Notice kind="error">{t('system.identity.testFailed', { reason: t(`system.identity.errors.${result.code}`, { defaultValue: t('system.identity.errors.generic') }) })}</Notice>)}
        {(actions.create.isError || actions.update.isError) && <Notice kind="error">{err(actions.create.error ?? actions.update.error)}</Notice>}
        <div className="flex justify-end gap-2"><Button type="button" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" variant="primary" disabled={!valid || actions.create.isPending || actions.update.isPending}>{t('common.save')}</Button></div>
      </form>
    </Modal>
  );
}

export default function IdentityProvidersSection() {
  const { t } = useTranslation();
  const { data = [], isLoading, isError } = useIdentityProviders();
  const lic = useLicense();
  const actions = useIdentityActions();
  const [form, setForm] = useState<{ type: IdpType; item?: IdentityProvider } | null>(null);
  const [confirm, setConfirm] = useState<IdentityProvider | null>(null);
  const licensed = lic.data?.features.includes('external-auth') ?? true;
  return (
    <div>
      <p className="mb-3 text-xs text-hud-muted">{t('system.identity.hint')}</p>
      {!licensed && <p role="status" data-testid="identity-unlicensed" className="mb-3 rounded-md border border-hud-warn p-2 text-xs text-hud-warn">{t('system.identity.unlicensed')}</p>}
      <div className="mb-3 flex gap-2">
        <Button variant="primary" disabled={!licensed} onClick={() => setForm({ type: 'ldap' })}>{t('system.identity.addLdap')}</Button>
        <Button variant="primary" disabled={!licensed} onClick={() => setForm({ type: 'oidc' })}>{t('system.identity.addOidc')}</Button>
      </div>
      {isLoading ? <p className="text-sm text-hud-muted">{t('common.loading')}</p> : isError ? <Notice kind="error">{t('system.identity.errors.generic')}</Notice>
        : data.length === 0 ? <p className="text-sm text-hud-muted" data-testid="identity-empty">{t('system.identity.empty')}</p>
        : (
          <ul className="flex flex-col gap-2">
            {data.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3 rounded-md border border-hud-border p-3" data-testid={`idp-${p.id}`}>
                <div>
                  <div className="font-medium">{p.name} <span className="ml-1 rounded border border-hud-border px-1.5 py-0.5 text-xs text-hud-muted">{t(`system.identity.type.${p.type}`)}</span>
                    <span className={`ml-1 text-xs ${p.enabled ? 'text-hud-ok' : 'text-hud-muted'}`}>{p.enabled ? t('system.identity.on') : t('system.identity.off')}</span></div>
                  <div className="text-xs text-hud-muted">{String(p.type === 'ldap' ? p.config.url : p.config.issuer)}</div>
                </div>
                <div className="flex gap-2">
                  <Button onClick={() => setForm({ type: p.type, item: p })}>{t('common.edit')}</Button>
                  <Button onClick={() => setConfirm(p)}>{t('common.delete')}</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      {form && <ProviderForm key={form.item?.id ?? 'new'} type={form.type} initial={form.item} onClose={() => setForm(null)} />}
      {confirm && (
        <Modal title={t('system.identity.deleteTitle')} onClose={() => setConfirm(null)}>
          <p className="mb-3 text-sm">{t('system.identity.deleteConfirm', { name: confirm.name })}</p>
          <div className="flex justify-end gap-2"><Button onClick={() => setConfirm(null)}>{t('common.cancel')}</Button><Button variant="danger" onClick={() => void actions.remove.mutateAsync(confirm.id).then(() => setConfirm(null))}>{t('common.delete')}</Button></div>
        </Modal>
      )}
    </div>
  );
}
