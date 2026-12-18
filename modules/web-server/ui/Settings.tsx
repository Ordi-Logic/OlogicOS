// Formulaire d'un site. Secrets jamais pré-remplis : un champ vide à l'édition conserve la valeur stockée.
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass, type SettingsProps, CredentialSourcePicker, useVaultBindings, useRunOnDraft } from '@ologicos/sdk';
import { base } from './api';

type Kind = 'text' | 'number' | 'secret' | 'textarea' | 'boolean' | 'select';
interface Field { key: string; kind: Kind; required?: boolean; default?: string | number | boolean; options?: string[] }
const F = (key: string, kind: Kind = 'text', o: Partial<Field> = {}): Field => ({ key, kind, ...o });

const SECTIONS: { id: string; fields: Field[] }[] = [
  { id: 'site', fields: [F('hosts'), F('isDefault', 'boolean'), F('bindAddress')] },
  { id: 'network', fields: [F('httpPort', 'number'), F('httpsPort', 'number'), F('redirectHttps', 'boolean'), F('hstsSeconds', 'number'), F('trustedProxies')] },
  { id: 'tls', fields: [F('tlsSource', 'select', { default: 'vault', options: ['vault', 'selfsigned'] }), F('certificatePem', 'textarea'), F('privateKeyPem', 'secret'), F('passphrase', 'secret')] },
  { id: 'content', fields: [F('source', 'select', { required: true }), F('rootPath'), F('indexFiles', 'text', { default: 'index.html,index.htm' }), F('defaultPage'), F('directoryListing', 'boolean'), F('spaFallback', 'boolean'), F('errorPage404'), F('errorPage403'), F('serveDotfiles', 'boolean'), F('denyGlobs', 'textarea')] },
  { id: 'http', fields: [F('compression', 'boolean', { default: true }), F('defaultCacheSeconds', 'number'), F('cacheRules', 'textarea'), F('customHeaders', 'textarea'), F('corsOrigins'), F('downloadGlobs', 'textarea'), F('maxResponseMb', 'number')] },
  { id: 'access', fields: [F('authBasic', 'boolean'), F('authToken', 'boolean'), F('authRealm'), F('publicGlobs', 'textarea'), F('ipAllow'), F('ipDeny'), F('rateLimitPerMin', 'number')] },
];
const ALL = SECTIONS.flatMap((s) => s.fields);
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
  const vault = useVaultBindings(instance);
  const draftNode = useRunOnDraft();
  const node = instance ? (instance.satelliteId ?? '') : (draftNode ?? '');

  useEffect(() => {
    apiFetch<{ sources: { ref: string; name: string; type: string }[] }>(`${base}/sources?node=${encodeURIComponent(node)}`).then((r) => setSources(r.sources)).catch(() => setSources([]));
  }, [node]);

  const set = (k: string, v: string | boolean) => { setValues((cur) => ({ ...cur, [k]: v })); setCheck(null); };
  const valueOf = (f: Field) => values[f.key] ?? (f.default !== undefined ? (typeof f.default === 'boolean' ? f.default : String(f.default)) : f.kind === 'boolean' ? false : '');
  const tlsSource = String(valueOf(F('tlsSource')));
  const hasHttps = String(valueOf(F('httpsPort'))).trim() !== '';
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

  const control = (f: Field) => {
    if (vault.covers(f.key)) return null;
    if (['certificatePem', 'privateKeyPem', 'passphrase'].includes(f.key) && tlsSource !== 'vault') return null;
    if (f.key === 'tlsSource' && !hasHttps) return null;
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
    <form onSubmit={submit} className="flex max-h-[80vh] flex-col gap-3 overflow-y-auto p-4" aria-label={t('settings.title')}>
      <label className="flex flex-col gap-1 text-sm">{t('settings.name')} *
        <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} data-testid="ws-field-name" />
      </label>
      {SECTIONS.map((s) => (
        <fieldset key={s.id} className="flex flex-col gap-2 rounded-md border border-hud-border p-2">
          <legend className="hud-label px-1">{t(`settings.sections.${s.id}`)}</legend>
          {s.id === 'tls' && hasHttps && tlsSource === 'vault' && <CredentialSourcePicker vault={vault} />}
          {s.id === 'tls' && !hasHttps && <p className="text-xs text-hud-muted">{t('settings.tlsNeedsPort')}</p>}
          {s.id === 'tls' && hasHttps && tlsSource === 'selfsigned' && <p className="text-xs text-hud-muted">{t('settings.selfSignedHint')}</p>}
          {s.id === 'content' && <p className="text-xs text-hud-muted">{t('settings.sourceHint')}</p>}
          {s.fields.map(control)}
        </fieldset>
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
