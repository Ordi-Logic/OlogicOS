// Formulaire d'un stockage : les champs affichés dépendent du type choisi. Secrets jamais pré-remplis : un champ vide à l'édition conserve la valeur stockée.
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass, type SettingsProps, CredentialSourcePicker, useVaultBindings, useModules } from '@ologicos/sdk';
import { base } from './api';

type Kind = 'text' | 'number' | 'secret' | 'textarea' | 'boolean' | 'select';
interface Field { key: string; kind: Kind; required?: boolean; default?: string | number | boolean; options?: string[] }
const F = (key: string, kind: Kind = 'text', o: Partial<Field> = {}): Field => ({ key, kind, ...o });
const R = { required: true };

export const TRANSPORTS: Record<string, Field[]> = {
  local: [F('basePath', 'text', R)],
  sftp: [F('host', 'text', R), F('port', 'number', { default: 22 }), F('username', 'text', R), F('password', 'secret'), F('privateKey', 'textarea'), F('passphrase', 'secret'), F('hostKeySha256'), F('basePath', 'text', { default: '/' })],
  ftp: [F('host', 'text', R), F('port', 'number'), F('tlsMode', 'select', { default: 'explicit', options: ['explicit', 'implicit', 'none'] }), F('allowSelfSigned', 'boolean', { default: false }), F('username'), F('password', 'secret'), F('basePath')],
  smb: [F('host', 'text', R), F('port', 'number', { default: 445 }), F('share', 'text', R), F('domain'), F('username', 'text', R), F('password', 'secret'), F('basePath')],
  nfs: [F('host', 'text', R), F('exportPath', 'text', R), F('uid', 'number', { default: 65534 }), F('gid', 'number', { default: 65534 }), F('nfsPort', 'number'), F('mountPort', 'number')],
  webdav: [F('endpoint', 'text', R), F('allowSelfSigned', 'boolean', { default: false }), F('username'), F('password', 'secret')],
  s3: [F('endpoint'), F('region', 'text', { default: 'us-east-1' }), F('bucket', 'text', R), F('accessKeyId', 'text', R), F('secretAccessKey', 'secret', R), F('forcePathStyle', 'boolean', { default: true }), F('basePrefix')],
  gridfs: [F('mongoUri', 'secret', R), F('dbName'), F('bucketName', 'text', { default: 'fs' })],
  'google-drive': [F('serviceAccountJson', 'secret', R), F('folderId', 'text', R)],
};
const SECRET_KEYS = new Set(['password', 'privateKey', 'passphrase', 'secretAccessKey', 'mongoUri', 'serviceAccountJson']);
const LEVELS = ['none', 'read', 'write'];

export default function Settings({ moduleId, instance, defaults, onClose }: SettingsProps) {
  const { t } = useTranslation('mod:file-manager');
  const c = instance?.config ?? defaults?.config ?? {};
  const [name, setName] = useState(instance?.name ?? defaults?.name ?? '');
  const [transport, setTransport] = useState(String(c.transport ?? 'sftp'));
  const [values, setValues] = useState<Record<string, string | boolean>>(() => Object.fromEntries(
    Object.entries(c).filter(([k]) => !SECRET_KEYS.has(k)).map(([k, v]) => [k, typeof v === 'boolean' ? v : String(v)]),
  ));
  const [operatorAccess, setOperatorAccess] = useState(String(c.operatorAccess ?? 'none'));
  const [aiAccess, setAiAccess] = useState(String(c.aiAccess ?? 'none'));
  const [serveAccess, setServeAccess] = useState(String(c.serveAccess ?? 'none'));
  const [shareAccess, setShareAccess] = useState(String(c.shareAccess ?? 'none'));
  // Serveurs de fichiers (SMB, FTP…) autorisés : liste d'ids. Instance existante sans le champ = tous (comportement d'avant) ; nouvelle = aucun.
  const modules = useModules().data ?? [];
  const clients = modules.filter((m) => m.status === 'loaded' && m.manifest?.federation?.shareClient === true).map((m) => m.id);
  const [shareModules, setShareModules] = useState<string[] | null>(typeof c.shareModules === 'string' ? c.shareModules.split(',').filter(Boolean) : null);
  const allowed = shareModules ?? (instance ? clients : []);
  const [test, setTest] = useState<{ state: 'idle' | 'running' } | { state: 'done'; ok: boolean; code?: string }>({ state: 'idle' });
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const vault = useVaultBindings(instance);

  const fields = TRANSPORTS[transport] ?? [];
  const sameType = !!instance && String(instance.config.transport) === transport;
  const valueOf = (f: Field) => values[f.key] ?? (SECRET_KEYS.has(f.key) ? '' : f.default !== undefined ? (typeof f.default === 'boolean' ? f.default : String(f.default)) : '');
  const missing = (f: Field) => !!f.required && !vault.covers(f.key) && !String(valueOf(f)).trim() && !(f.kind === 'secret' && sameType && instance?.config[f.key]);
  const invalid = !name.trim() || fields.some(missing);

  const config = () => {
    const out: Record<string, unknown> = { transport, operatorAccess, aiAccess, serveAccess, shareAccess, shareModules: allowed.join(',') };
    for (const f of fields) {
      const v = valueOf(f);
      if (f.kind === 'boolean') { out[f.key] = v === true; continue; }
      const s = String(v);
      if (SECRET_KEYS.has(f.key)) { if (s) out[f.key] = s; continue; }
      if (f.kind === 'number') { if (s.trim()) out[f.key] = Number(s); continue; }
      if (s.trim() || instance) out[f.key] = s.trim();
    }
    return out;
  };

  const describe = (e: unknown) => (e instanceof ApiError ? [e.message, ...e.details].join(' — ') : t('errors.FAILED'));
  const runTest = async () => {
    setTest({ state: 'running' }); setErr(null);
    try { setTest({ state: 'done', ...(await apiFetch<{ ok: boolean; code?: string }>(`${base}/test-connection`, { method: 'POST', json: { instanceId: instance?.id, config: { ...config(), ...vault.testPayload() } } })) }); }
    catch (e) { setTest({ state: 'idle' }); setErr(describe(e)); }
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
  const set = (k: string, v: string | boolean) => { setValues((cur) => ({ ...cur, [k]: v })); setTest({ state: 'idle' }); };

  const control = (f: Field) => {
    if (vault.covers(f.key)) return null;
    const label = t(`module.fields.${f.key}`);
    if (f.kind === 'boolean') return <label key={f.key} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={valueOf(f) === true} onChange={(e) => set(f.key, e.target.checked)} />{label}</label>;
    const common = { className: inputClass, value: String(valueOf(f)), 'aria-invalid': missing(f), 'data-testid': `fm-field-${f.key}` };
    const keep = SECRET_KEYS.has(f.key) && sameType ? t('settings.keepSecret') : '';
    return (
      <label key={f.key} className="flex flex-col gap-1 text-sm">{label}{f.required ? ' *' : ''}
        {f.kind === 'textarea'
          ? <textarea {...common} className={`${inputClass} h-24 font-mono text-xs`} autoComplete="off" placeholder={keep} onChange={(e) => set(f.key, e.target.value)} />
          : f.kind === 'select'
            ? <select {...common} onChange={(e) => set(f.key, e.target.value)}>{f.options!.map((o) => <option key={o} value={o}>{t(`module.options.${f.key}.${o}`)}</option>)}</select>
            : <input {...common} type={f.kind === 'secret' ? 'password' : f.kind === 'number' ? 'number' : 'text'} autoComplete={f.kind === 'secret' ? 'new-password' : 'off'} placeholder={keep} onChange={(e) => set(f.key, e.target.value)} />}
      </label>
    );
  };
  const level = (value: string, onChange: (v: string) => void, key: string, levels: string[] = LEVELS) => (
    <label className="flex flex-col gap-1 text-sm">{t(`module.fields.${key}`)}
      <select className={inputClass} value={value} onChange={(e) => onChange(e.target.value)} data-testid={`fm-field-${key}`}>
        {levels.map((l) => <option key={l} value={l}>{t(`access.levels.${l}`)}</option>)}
      </select>
    </label>
  );

  return (
    <form onSubmit={submit} className="flex max-h-[80vh] flex-col gap-3 overflow-y-auto p-4" aria-label={t('settings.title')}>
      <label className="flex flex-col gap-1 text-sm">{t('settings.name')} *
        <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} data-testid="fm-field-name" />
      </label>
      <label className="flex flex-col gap-1 text-sm">{t('module.fields.transport')}
        <select className={inputClass} value={transport} onChange={(e) => { setTransport(e.target.value); setTest({ state: 'idle' }); }} data-testid="fm-field-transport">
          {Object.keys(TRANSPORTS).map((k) => <option key={k} value={k}>{t(`types.${k}`)}</option>)}
        </select>
      </label>
      <p className="text-xs text-hud-muted">{t(`settings.hints.${transport}`)}</p>
      {['sftp', 'ftp', 'smb', 'webdav'].includes(transport) && <CredentialSourcePicker vault={vault} />}
      {fields.map(control)}
      <fieldset className="grid grid-cols-2 gap-2 rounded-md border border-hud-border p-2">
        <legend className="hud-label px-1">{t('settings.access')}</legend>
        {level(operatorAccess, setOperatorAccess, 'operatorAccess')}
        {level(aiAccess, setAiAccess, 'aiAccess')}
        {level(serveAccess, setServeAccess, 'serveAccess', ['none', 'read'])}
        {level(shareAccess, setShareAccess, 'shareAccess')}
        {shareAccess !== 'none' && (
          <div className="col-span-2 flex flex-col gap-1 text-sm" data-testid="fm-share-modules">
            <span>{t('module.fields.shareModules')}</span>
            <div className="flex flex-wrap items-center gap-1">
              {allowed.map((id) => (
                <span key={id} className="inline-flex items-center gap-1 rounded-md border border-hud-accent px-2 py-0.5 text-xs text-hud-primary">
                  {t('module.name', { ns: `mod:${id}`, defaultValue: id })}
                  <button type="button" aria-label={t('settings.shareModuleRemove', { name: t('module.name', { ns: `mod:${id}`, defaultValue: id }) })} onClick={() => setShareModules(allowed.filter((x) => x !== id))}>×</button>
                </span>
              ))}
              {allowed.length === 0 && <span className="text-xs text-hud-muted">{t('settings.shareModulesNone')}</span>}
            </div>
            {clients.some((id) => !allowed.includes(id)) && (
              <select className={inputClass} value="" onChange={(e) => e.target.value && setShareModules([...allowed, e.target.value])} data-testid="fm-share-add">
                <option value="">{t('settings.shareModuleAdd')}</option>
                {clients.filter((id) => !allowed.includes(id)).map((id) => <option key={id} value={id}>{t('module.name', { ns: `mod:${id}`, defaultValue: id })}</option>)}
              </select>
            )}
          </div>
        )}
        <p className="col-span-2 text-xs text-hud-muted">{t('access.hint')}</p>
      </fieldset>
      <div className="flex items-center gap-2">
        <Button onClick={() => void runTest()} disabled={invalid || test.state === 'running'} data-testid="fm-test">{t(test.state === 'running' ? 'settings.testing' : 'settings.test')}</Button>
        {test.state === 'done' && <span role="status" className={`text-sm ${test.ok ? 'text-hud-ok' : 'text-hud-danger'}`}>{test.ok ? t('settings.testOk') : t(`errors.${test.code}`, { defaultValue: test.code })}</span>}
      </div>
      {err && <p className="text-sm text-hud-danger" role="alert">{err}</p>}
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{t('cancel')}</Button>
        <Button type="submit" variant="primary" disabled={invalid || vault.incomplete || saving} data-testid="fm-save">{t('save')}</Button>
      </div>
    </form>
  );
}
