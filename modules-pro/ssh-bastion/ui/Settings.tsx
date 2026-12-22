// Formulaire d'instance personnalisé : hôte SSH autonome du Bastion, test de connexion et épinglage de la clé d'hôte.
// Secrets jamais pré-remplis : un champ vide à l'édition conserve la valeur stockée.
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass, type SettingsProps, CredentialSourcePicker, useVaultBindings } from '@ologicos/sdk';
import { base } from './api';

const HOST = /^[A-Za-z0-9.:-]{1,253}$/;
const GROUPS = ['Serveurs', 'Réseau', 'VMs', 'Custom'];
interface Form { instanceName: string; group: string; environment: string; osType: string; host: string; port: string; username: string; authType: 'password' | 'privateKey'; password: string; privateKey: string; sshHostKeySha256: string; keepAliveIntervalSec: string; recordSessionTranscript: boolean }
type Test = { state: 'idle' | 'running' } | { state: 'done'; ok: boolean; code?: string; hostKeySha256?: string | null; pinned?: boolean } | { state: 'fail'; reason: string };

export default function Settings({ moduleId, instance, onClose }: SettingsProps) {
  const { t } = useTranslation('mod:ssh-bastion');
  const c = instance?.config ?? {};
  const [f, setF] = useState<Form>({
    instanceName: instance?.name ?? '', group: String(c.group ?? 'Custom'), environment: String(c.environment ?? 'dev'), osType: String(c.osType ?? 'linux'),
    host: String(c.host ?? ''), port: String(c.port ?? 22), username: String(c.username ?? ''), authType: c.authType === 'password' ? 'password' : 'privateKey',
    password: '', privateKey: '', sshHostKeySha256: String(c.sshHostKeySha256 ?? ''), keepAliveIntervalSec: String(c.keepAliveIntervalSec ?? 30), recordSessionTranscript: c.recordSessionTranscript !== false,
  });
  const [test, setTest] = useState<Test>({ state: 'idle' });
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const vault = useVaultBindings(instance);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((cur) => ({ ...cur, [k]: v }));
  const port = Number(f.port); const ka = Number(f.keepAliveIntervalSec);
  const hasSecret = f.authType === 'password' ? !!f.password || (!!instance && c.authType === 'password') : !!f.privateKey || (!!instance && c.authType !== 'password');
  const errors = { instanceName: !f.instanceName.trim(), host: !HOST.test(f.host.trim()), port: !Number.isInteger(port) || port < 1 || port > 65535, username: !vault.covers('username') && !f.username.trim(), keepAliveIntervalSec: !Number.isFinite(ka) || ka < 5 || ka > 300, secret: !vault.covers('privateKey') && !hasSecret };
  const invalid = Object.values(errors).some(Boolean);
  const secrets = () => ({ ...(f.authType === 'password' && f.password ? { password: f.password } : {}), ...(f.authType === 'privateKey' && f.privateKey ? { privateKey: f.privateKey } : {}) });
  const cfg = () => ({ instanceName: f.instanceName.trim(), group: f.group, environment: f.environment, osType: f.osType, host: f.host.trim(), port, username: f.username.trim(), authType: f.authType, keepAliveIntervalSec: ka, recordSessionTranscript: f.recordSessionTranscript, ...(f.sshHostKeySha256.trim() ? { sshHostKeySha256: f.sshHostKeySha256.trim() } : {}), ...secrets() });

  const runTest = async () => {
    setTest({ state: 'running' });
    try { setTest({ state: 'done', ...(await apiFetch<{ ok: boolean; code?: string; hostKeySha256?: string | null; pinned?: boolean }>(`${base}/test-connection`, { method: 'POST', json: { instanceId: instance?.id, config: { ...cfg(), ...vault.testPayload() } } })) }); }
    catch (e) { setTest({ state: 'fail', reason: e instanceof ApiError ? e.message : 'error' }); }
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (invalid || vault.incomplete) return;
    setSaving(true); setErr(null);
    try {
      const body = { name: f.instanceName.trim(), config: cfg() };
      if (instance) await apiFetch(`/api/instances/${instance.id}`, { method: 'PATCH', json: { ...body, ...vault.payload() } });
      else await apiFetch('/api/instances', { method: 'POST', json: { moduleId, ...body, ...vault.payload() } });
      onClose();
    } catch (x) { setErr(x instanceof ApiError ? x.message : t('settings.saveError')); setSaving(false); }
  };
  const Field = ({ k, label, type = 'text', bad }: { k: keyof Form & string; label: string; type?: string; bad?: boolean }) => ( // appelé comme fonction (pas un composant) : le focus survit aux frappes
    <label className="flex flex-col gap-1 text-sm">{label}
      <input className={inputClass} type={type} value={String(f[k as keyof Form])} aria-invalid={bad} onChange={(e) => set(k as keyof Form, e.target.value as never)} />
      {bad && <span className="text-xs text-hud-danger" role="alert">{t('settings.required')}</span>}
    </label>
  );
  const Select = ({ k, label, options }: { k: keyof Form & string; label: string; options: string[] }) => (
    <label className="flex flex-col gap-1 text-sm">{label}
      <select className={inputClass} value={String(f[k as keyof Form])} onChange={(e) => set(k as keyof Form, e.target.value as never)}>{options.map((o) => <option key={o} value={o}>{k === 'group' ? o : t(`${k === 'osType' ? 'os' : 'env'}.${o}`, { defaultValue: o })}</option>)}</select>
    </label>
  );

  return (
    <form onSubmit={submit} className="flex max-h-[80vh] flex-col gap-3 overflow-y-auto p-4" aria-label={t('settings.title')}>
      {Field({ k: 'instanceName', label: t('module.fields.instanceName'), bad: errors.instanceName })}
      <div className="grid grid-cols-3 gap-2">
        {Select({ k: 'group', label: t('module.fields.group'), options: GROUPS })}
        {Select({ k: 'environment', label: t('module.fields.environment'), options: ['dev', 'prod', 'network'] })}
        {Select({ k: 'osType', label: t('module.fields.osType'), options: ['linux', 'cisco-ios', 'cisco-aireos', 'freebsd'] })}
      </div>
      <div className="grid grid-cols-3 gap-2"><div className="col-span-2">{Field({ k: 'host', label: t('module.fields.host'), bad: errors.host })}</div>{Field({ k: 'port', label: t('module.fields.port'), type: 'number', bad: errors.port })}</div>
      <CredentialSourcePicker vault={vault} />
      {!vault.covers('privateKey') && <>
      {Field({ k: 'username', label: t('module.fields.username'), bad: errors.username })}
      <label className="flex flex-col gap-1 text-sm">{t('module.fields.authType')}
        <select className={inputClass} value={f.authType} onChange={(e) => set('authType', e.target.value as Form['authType'])}><option value="privateKey">{t('quick.privateKey')}</option><option value="password">{t('quick.password')}</option></select>
      </label>
      {f.authType === 'password'
        ? <label className="flex flex-col gap-1 text-sm">{t('module.fields.password')}<input className={inputClass} type="password" autoComplete="new-password" placeholder={instance ? t('settings.keepSecret') : ''} value={f.password} onChange={(e) => set('password', e.target.value)} /></label>
        : <label className="flex flex-col gap-1 text-sm">{t('module.fields.privateKey')}<textarea className={`${inputClass} h-24 font-mono text-xs`} autoComplete="off" placeholder={instance ? t('settings.keepSecret') : ''} value={f.privateKey} onChange={(e) => set('privateKey', e.target.value)} /></label>}
      {errors.secret && <p className="text-xs text-hud-danger" role="alert">{t('settings.secretRequired')}</p>}
      </>}
      {Field({ k: 'sshHostKeySha256', label: t('module.fields.sshHostKeySha256') })}
      {Field({ k: 'keepAliveIntervalSec', label: t('module.fields.keepAliveIntervalSec'), type: 'number', bad: errors.keepAliveIntervalSec })}
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.recordSessionTranscript} onChange={(e) => set('recordSessionTranscript', e.target.checked)} />{t('module.fields.recordSessionTranscript')}</label>
      <div className="flex items-center gap-2">
        <Button type="button" onClick={() => void runTest()} disabled={invalid || test.state === 'running'}>{test.state === 'running' ? t('settings.testing') : t('settings.test')}</Button>
        {test.state === 'done' && <span role="status" className={test.ok ? 'text-hud-ok' : 'text-hud-danger'}>{test.ok ? t('settings.testOk') : t(`errors.${test.code}`, { defaultValue: test.code })}</span>}
        {test.state === 'fail' && <span role="alert" className="text-hud-danger">{t('settings.testFail', { reason: test.reason })}</span>}
      </div>
      {test.state === 'done' && test.hostKeySha256 && (
        <div className="rounded border border-hud-border p-2 text-xs"><code className="break-all">{test.hostKeySha256}</code>
          {f.sshHostKeySha256 !== test.hostKeySha256 && <Button type="button" className="ml-2" onClick={() => set('sshHostKeySha256', test.hostKeySha256!)}>{t('settings.pin')}</Button>}
        </div>)}
      {!f.sshHostKeySha256 && <p className="text-xs text-hud-warn">{t('settings.noPin')}</p>}
      {err && <p className="text-sm text-hud-danger" role="alert">{err}</p>}
      <div className="flex justify-end gap-2"><Button type="button" onClick={onClose}>{t('cancel')}</Button><Button type="submit" variant="primary" disabled={invalid || vault.incomplete || saving}>{t('save')}</Button></div>
    </form>
  );
}
