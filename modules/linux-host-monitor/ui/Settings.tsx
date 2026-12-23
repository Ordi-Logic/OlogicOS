// Formulaire d'instance personnalisé (autoGenerateFromSchema = false) : test de connexion SSH (OS, noyau, gestionnaire de paquets,
// niveau sudo) et épinglage de la clé d'hôte. Secrets jamais pré-remplis : un champ vide à l'édition conserve la valeur stockée.
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass, type SettingsProps, CredentialSourcePicker, useVaultBindings } from '@ologicos/sdk';
import { errText } from './useHost';

const HOST = /^[A-Za-z0-9.:-]{1,253}$/;
interface Form {
  instanceName: string; host: string; sshPort: string; sshHostKeySha256: string; username: string; authType: 'password' | 'privateKey'; password: string; privateKey: string;
  sudoPassword: string; autoRefreshUpdates: boolean; updatesCheckIntervalHours: string; pollingIntervalSec: string;
}
interface Probe { ok: boolean; error?: string; distro?: string; version?: string | null; arch?: string | null; kernel?: string | null; packageManager?: string | null; sudo?: string; hostKeySha256?: string | null }
type Test = { state: 'idle' | 'running' } | ({ state: 'done' } & Probe) | { state: 'fail'; reason: string };

export default function Settings({ moduleId, instance, onClose }: SettingsProps) {
  const { t } = useTranslation('mod:linux-host-monitor');
  const c = instance?.config ?? {};
  const [f, setF] = useState<Form>({
    instanceName: instance?.name ?? '', host: String(c.host ?? ''), sshPort: String(c.sshPort ?? 22), sshHostKeySha256: String(c.sshHostKeySha256 ?? ''), username: String(c.username ?? ''),
    authType: c.authType === 'password' ? 'password' : 'privateKey', password: '', privateKey: '', sudoPassword: '', autoRefreshUpdates: c.autoRefreshUpdates !== false,
    updatesCheckIntervalHours: String(c.updatesCheckIntervalHours ?? 6), pollingIntervalSec: String(c.pollingIntervalSec ?? 30),
  });
  const [test, setTest] = useState<Test>({ state: 'idle' });
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const vault = useVaultBindings(instance);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((cur) => ({ ...cur, [k]: v }));
  const poll = Number(f.pollingIntervalSec); const hours = Number(f.updatesCheckIntervalHours); const port = Number(f.sshPort);
  const hasSecret = f.authType === 'password' ? !!f.password || (!!instance && c.authType === 'password') : !!f.privateKey || (!!instance && c.authType !== 'password');
  const errors = {
    instanceName: !f.instanceName.trim(), host: !HOST.test(f.host.trim()), sshPort: !Number.isInteger(port) || port < 1 || port > 65535, username: !vault.covers('username') && !f.username.trim(),
    pollingIntervalSec: !Number.isFinite(poll) || poll < 10 || poll > 3600, updatesCheckIntervalHours: !Number.isFinite(hours) || hours < 1 || hours > 24, secret: !vault.covers('privateKey') && !hasSecret,
  };
  const invalid = Object.values(errors).some(Boolean);

  const secrets = () => ({ ...(f.authType === 'password' && f.password ? { password: f.password } : {}), ...(f.authType === 'privateKey' && f.privateKey ? { privateKey: f.privateKey } : {}), ...(f.sudoPassword ? { sudoPassword: f.sudoPassword } : {}) });
  const runTest = async () => {
    setTest({ state: 'running' });
    const body = { instanceId: instance?.id, ...vault.testPayload(), host: f.host.trim(), sshPort: port, username: f.username.trim(), authType: f.authType, ...(f.sshHostKeySha256.trim() ? { sshHostKeySha256: f.sshHostKeySha256.trim() } : {}), ...secrets() };
    try { setTest({ state: 'done', ...(await apiFetch<Probe>(`/api/modules/${moduleId}/test-connection`, { method: 'POST', json: body })) }); }
    catch (e) { setTest({ state: 'fail', reason: e instanceof ApiError ? e.message : 'error' }); }
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (invalid || vault.incomplete) return;
    setSaving(true); setErr(null);
    try {
      const config = {
        instanceName: f.instanceName.trim(), host: f.host.trim(), sshPort: port, username: f.username.trim(), authType: f.authType, autoRefreshUpdates: f.autoRefreshUpdates,
        updatesCheckIntervalHours: hours, pollingIntervalSec: poll, ...(f.sshHostKeySha256.trim() ? { sshHostKeySha256: f.sshHostKeySha256.trim() } : {}), ...secrets(),
      };
      const body = { name: f.instanceName.trim(), config };
      if (instance) await apiFetch(`/api/instances/${instance.id}`, { method: 'PATCH', json: { ...body, ...vault.payload() } });
      else await apiFetch('/api/instances', { method: 'POST', json: { moduleId, ...body, ...vault.payload() } });
      onClose();
    } catch (x) { setErr(x instanceof ApiError ? x.message : t('settings.saveError')); setSaving(false); }
  };

  const msg = (k: keyof typeof errors) => (k === 'pollingIntervalSec' ? t('settings.range', { min: 10, max: 3600 }) : k === 'updatesCheckIntervalHours' ? t('settings.range', { min: 1, max: 24 }) : k === 'sshPort' ? t('settings.range', { min: 1, max: 65535 }) : t('settings.required'));
  const field = (k: keyof Form & keyof typeof errors, type = 'text') => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      <input className={inputClass} type={type} value={f[k] as string} onChange={(e) => set(k, e.target.value as never)} aria-invalid={errors[k]} />
      {errors[k] && <span className="text-xs text-hud-danger">{msg(k)}</span>}</label>);
  const secret = (k: 'password' | 'privateKey' | 'sudoPassword') => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      {k === 'privateKey'
        ? <textarea className={`${inputClass} font-mono`} rows={4} autoComplete="off" spellCheck={false} value={f[k]} placeholder={instance ? t('settings.secretUnchanged') : ''} onChange={(e) => set(k, e.target.value)} />
        : <input className={inputClass} type="password" autoComplete="off" value={f[k]} placeholder={instance ? t('settings.secretUnchanged') : ''} onChange={(e) => set(k, e.target.value)} />}
      {k !== 'sudoPassword' && errors.secret && <span className="text-xs text-hud-danger">{t('settings.required')}</span>}
      {k === 'sudoPassword' && <span className="text-xs text-hud-muted">{t('settings.sudoHint')}</span>}</label>);
  const canTest = !errors.host && !errors.username && !errors.sshPort && test.state !== 'running';

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3" data-testid="lhm-settings">
      {field('instanceName')}<CredentialSourcePicker vault={vault} />{field('host')}{field('sshPort', 'number')}{!vault.covers('username') && field('username')}
      {!vault.covers('privateKey') && <>
        <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.authType')}</span>
          <select className={inputClass} data-testid="lhm-auth" value={f.authType} onChange={(e) => set('authType', e.target.value as Form['authType'])}><option value="privateKey">{t('settings.authKey')}</option><option value="password">{t('settings.authPassword')}</option></select></label>
        {f.authType === 'password' ? secret('password') : secret('privateKey')}
      </>}
      {secret('sudoPassword')}
      <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.sshHostKeySha256')}</span><input className={inputClass} data-testid="lhm-pin" value={f.sshHostKeySha256} onChange={(e) => set('sshHostKeySha256', e.target.value)} /></label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.autoRefreshUpdates} onChange={(e) => set('autoRefreshUpdates', e.target.checked)} />{t('module.fields.autoRefreshUpdates')}</label>
      {field('updatesCheckIntervalHours', 'number')}{field('pollingIntervalSec', 'number')}
      <div className="flex flex-wrap items-start gap-3">
        <Button type="button" data-testid="lhm-test" disabled={!canTest} onClick={() => void runTest()}>{test.state === 'running' ? t('settings.testing') : t('settings.test')}</Button>
        <div role="status" className="flex flex-col text-sm" data-testid="lhm-test-result">
          {test.state === 'done' && (test.ok ? (
            <>
              <span className="text-hud-ok" data-testid="lhm-test-os">{t('settings.testOk', { distro: test.distro ?? '—', arch: test.arch ?? '—' })}</span>
              <span>{t('settings.testKernel', { kernel: test.kernel ?? '—' })}</span>
              <span data-testid="lhm-test-pm">{t('settings.testManager', { manager: test.packageManager ?? t('settings.none') })}</span>
              <span className={test.sudo === 'none' || test.sudo === 'required' ? 'text-hud-warn' : ''}>{t('settings.testSudo', { level: t(`settings.sudo.${test.sudo ?? 'none'}`, { defaultValue: test.sudo ?? '' }) })}</span>
              {test.hostKeySha256 && !f.sshHostKeySha256 && <Button type="button" data-testid="lhm-pin-btn" onClick={() => set('sshHostKeySha256', test.hostKeySha256 ?? '')}>{t('settings.pin', { fp: test.hostKeySha256 })}</Button>}
            </>) : <span className="text-hud-danger">{t('settings.testFail', { reason: errText(t, test.error ?? 'error') })}</span>)}
          {test.state === 'fail' && <span className="text-hud-danger">{t('settings.testFail', { reason: errText(t, test.reason) })}</span>}
        </div>
      </div>
      {err && <p role="alert" className="text-sm text-hud-danger">{err}</p>}
      <div className="flex justify-end gap-2"><Button type="button" onClick={onClose}>{t('cancel')}</Button><Button type="submit" variant="primary" disabled={invalid || vault.incomplete || saving}>{t('save')}</Button></div>
    </form>
  );
}
