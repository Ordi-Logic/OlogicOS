// Formulaire d'instance : transport WinRM ou SSH, coffre-fort, test de connexion avec épinglage, et préparation de l'hôte (script JEA).
// Secrets jamais pré-remplis : un champ vide à l'édition conserve la valeur stockée.
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass, type SettingsProps, CredentialSourcePicker, useVaultBindings } from '@ologicos/sdk';
import { buildJeaScript, generatePassword, isUsablePassword, DEFAULT_ACCOUNT, DEFAULT_CONFIGURATION } from './jeaScript';
import { copyText, errText } from './useWindows';

const HOST = /^[A-Za-z0-9.:-]{1,253}$/;
const STANDARD = 'Microsoft.PowerShell';
type Transport = 'winrm' | 'ssh';
interface Form {
  instanceName: string; host: string; transport: Transport; username: string; authType: 'password' | 'privateKey'; password: string; privateKey: string;
  winrmPort: string; winrmUseSsl: boolean; winrmAllowInsecureCert: boolean; winrmCertSha256: string; winrmAuthType: string; winrmConfigurationName: string;
  sshPort: string; sshHostKeySha256: string; monitoredServices: string; alertOnAllAutoServices: boolean; pollingIntervalSec: string; updatesCheckIntervalHours: string;
}
interface Probe { ok: boolean; error?: string; detail?: string; hostname?: string | null; os?: string | null; build?: string | null; fingerprint?: string | null }
type Test = { state: 'idle' | 'running' } | ({ state: 'done' } & Probe) | { state: 'fail'; reason: string };

const unset = (v: unknown) => (v === undefined || v === null || v === 'none' ? '' : String(v));

export default function Settings({ moduleId, instance, defaults, onClose }: SettingsProps) {
  const { t, i18n } = useTranslation('mod:windows');
  const c: Record<string, unknown> = instance?.config ?? defaults?.config ?? {};
  const [f, setF] = useState<Form>({
    instanceName: instance?.name ?? defaults?.name ?? '', host: String(c.host ?? ''), transport: c.transport === 'ssh' ? 'ssh' : 'winrm',
    username: String(c.username ?? ''), authType: c.authType === 'privateKey' ? 'privateKey' : 'password', password: '', privateKey: '',
    winrmPort: String(c.winrmPort ?? 5986), winrmUseSsl: c.winrmUseSsl !== false, winrmAllowInsecureCert: c.winrmAllowInsecureCert !== false,
    winrmCertSha256: unset(c.winrmCertSha256), winrmAuthType: String(c.winrmAuthType ?? 'negotiate'),
    winrmConfigurationName: c.winrmConfigurationName === STANDARD ? '' : String(c.winrmConfigurationName ?? DEFAULT_CONFIGURATION),
    sshPort: String(c.sshPort ?? 22), sshHostKeySha256: unset(c.sshHostKeySha256),
    monitoredServices: c.monitoredServices === ',' ? '' : String(c.monitoredServices ?? ''), alertOnAllAutoServices: c.alertOnAllAutoServices !== false,
    pollingIntervalSec: String(c.pollingIntervalSec ?? 60), updatesCheckIntervalHours: String(c.updatesCheckIntervalHours ?? 6),
  });
  const [test, setTest] = useState<Test>({ state: 'idle' });
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [svcPassword, setSvcPassword] = useState('');
  const [copied, setCopied] = useState<'idle' | 'ok' | 'fail'>('idle');
  const vault = useVaultBindings(instance);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((cur) => ({ ...cur, [k]: v }));

  const winrm = f.transport === 'winrm';
  const authType = winrm ? 'password' : f.authType;
  const secretKey = authType === 'privateKey' ? 'privateKey' as const : 'password' as const;
  const poll = Number(f.pollingIntervalSec);
  const port = Number(winrm ? f.winrmPort : f.sshPort);
  const updatesEvery = Number(f.updatesCheckIntervalHours);
  const hasSecret = !!f[secretKey] || (!!instance && (instance.config?.authType ?? 'password') === authType);
  const errors = {
    instanceName: !f.instanceName.trim(), host: !HOST.test(f.host.trim()),
    port: !Number.isInteger(port) || port < 1 || port > 65535,
    username: !vault.covers('username') && !f.username.trim(),
    pollingIntervalSec: !Number.isFinite(poll) || poll < 15 || poll > 3600,
    secret: !vault.covers(secretKey) && !hasSecret,
    updatesCheckIntervalHours: f.updatesCheckIntervalHours.trim() === '' || !Number.isInteger(updatesEvery) || updatesEvery < 0 || updatesEvery > 168,
  };
  const invalid = Object.values(errors).some(Boolean);

  // Une valeur vide serait remplacée par le défaut du manifeste (ou ignorée en édition) : les « vides » ont une forme explicite.
  const fields = () => ({
    host: f.host.trim(), transport: f.transport, username: f.username.trim(), authType,
    winrmPort: Number(f.winrmPort), winrmUseSsl: f.winrmUseSsl, winrmAllowInsecureCert: f.winrmAllowInsecureCert,
    winrmCertSha256: f.winrmCertSha256.trim() || 'none', winrmAuthType: f.winrmAuthType, winrmConfigurationName: f.winrmConfigurationName.trim() || STANDARD,
    sshPort: Number(f.sshPort), sshHostKeySha256: f.sshHostKeySha256.trim() || 'none',
    ...(f[secretKey] ? { [secretKey]: f[secretKey] } : {}),
  });
  const runTest = async () => {
    setTest({ state: 'running' });
    try { setTest({ state: 'done', ...(await apiFetch<Probe>(`/api/modules/${moduleId}/test-connection`, { method: 'POST', json: { ...(instance ? { instanceId: instance.id } : {}), ...vault.testPayload(), ...fields() } })) }); }
    catch (e) { setTest({ state: 'fail', reason: e instanceof ApiError ? e.message : 'error' }); }
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (invalid || vault.incomplete) return;
    setSaving(true); setErr(null);
    try {
      const config = { instanceName: f.instanceName.trim(), ...fields(), monitoredServices: f.monitoredServices.trim() || ',', alertOnAllAutoServices: f.alertOnAllAutoServices, pollingIntervalSec: poll, updatesCheckIntervalHours: updatesEvery };
      const body = { name: f.instanceName.trim(), config };
      if (instance) await apiFetch(`/api/instances/${instance.id}`, { method: 'PATCH', json: { ...body, ...vault.payload() } });
      else await apiFetch('/api/instances', { method: 'POST', json: { moduleId, ...body, ...vault.payload() } });
      onClose();
    } catch (x) { setErr(x instanceof ApiError ? x.message : t('settings.saveError')); setSaving(false); }
  };

  const configName = f.winrmConfigurationName.trim() || DEFAULT_CONFIGURATION;
  const canCopy = isUsablePassword(svcPassword) && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(configName) && configName !== STANDARD;
  const copyScript = async () => setCopied((await copyText(buildJeaScript({ password: svcPassword, configurationName: configName, lang: i18n.language }))) ? 'ok' : 'fail');
  const usePassword = () => setF((cur) => ({ ...cur, username: DEFAULT_ACCOUNT, password: svcPassword, authType: 'password' }));

  const msg = (k: keyof typeof errors) => (k === 'pollingIntervalSec' ? t('settings.range', { min: 15, max: 3600 }) : k === 'updatesCheckIntervalHours' ? t('settings.range', { min: 0, max: 168 }) : k === 'port' ? t('settings.range', { min: 1, max: 65535 }) : t('settings.required'));
  const text = (k: 'instanceName' | 'host' | 'username' | 'pollingIntervalSec' | 'updatesCheckIntervalHours' | 'winrmPort' | 'sshPort' | 'winrmCertSha256' | 'sshHostKeySha256' | 'winrmConfigurationName' | 'monitoredServices', o: { type?: string; error?: keyof typeof errors; hint?: string; placeholder?: string } = {}) => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      <input className={inputClass} data-testid={`win-field-${k}`} type={o.type ?? 'text'} value={f[k]} placeholder={o.placeholder} onChange={(e) => set(k, e.target.value)} aria-invalid={o.error ? errors[o.error] : undefined} />
      {o.error && errors[o.error] && <span className="text-xs text-hud-danger">{msg(o.error)}</span>}
      {o.hint && <span className="text-xs text-hud-muted">{o.hint}</span>}</label>);
  const check = (k: 'winrmUseSsl' | 'winrmAllowInsecureCert' | 'alertOnAllAutoServices') => (
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" data-testid={`win-field-${k}`} checked={f[k]} onChange={(e) => set(k, e.target.checked)} />{t(`module.fields.${k}`)}</label>);

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3" data-testid="win-settings">
      {text('instanceName', { error: 'instanceName' })}
      <CredentialSourcePicker vault={vault} />
      {text('host', { error: 'host' })}
      <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.transport')}</span>
        <select className={inputClass} data-testid="win-transport" value={f.transport} onChange={(e) => set('transport', e.target.value as Transport)}>
          <option value="winrm">{t('settings.transportWinrm')}</option><option value="ssh">{t('settings.transportSsh')}</option></select></label>
      {winrm ? <>
        {text('winrmPort', { type: 'number', error: 'port' })}
        {check('winrmUseSsl')}
        {!f.winrmUseSsl && <p role="alert" className="text-xs text-hud-warn">{t('settings.noSslWarning')}</p>}
        {f.winrmUseSsl && <>{check('winrmAllowInsecureCert')}{text('winrmCertSha256', { hint: t('settings.certHint') })}</>}
        <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.winrmAuthType')}</span>
          <select className={inputClass} data-testid="win-winrm-auth" value={f.winrmAuthType} onChange={(e) => set('winrmAuthType', e.target.value)}>
            <option value="negotiate">{t('settings.authNegotiate')}</option><option value="ntlm">{t('settings.authNtlm')}</option><option value="kerberos">{t('settings.authKerberos')}</option></select>
          {f.winrmAuthType === 'kerberos' && <span className="text-xs text-hud-warn">{t('errors.AUTH_UNSUPPORTED')}</span>}</label>
        {text('winrmConfigurationName', { hint: t('settings.configurationHint'), placeholder: STANDARD })}
      </> : <>
        {text('sshPort', { type: 'number', error: 'port' })}
        {text('sshHostKeySha256')}
      </>}
      {!vault.covers('username') && text('username', { error: 'username' })}
      {!vault.covers(secretKey) && <>
        {!winrm && <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.authType')}</span>
          <select className={inputClass} data-testid="win-auth" value={f.authType} onChange={(e) => set('authType', e.target.value as Form['authType'])}><option value="password">{t('settings.authPassword')}</option><option value="privateKey">{t('settings.authKey')}</option></select></label>}
        <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${secretKey}`)}</span>
          {secretKey === 'privateKey'
            ? <textarea className={`${inputClass} font-mono`} data-testid="win-field-privateKey" rows={4} autoComplete="off" spellCheck={false} value={f.privateKey} placeholder={instance ? t('settings.secretUnchanged') : ''} onChange={(e) => set('privateKey', e.target.value)} />
            : <input className={inputClass} data-testid="win-field-password" type="password" autoComplete="new-password" value={f.password} placeholder={instance ? t('settings.secretUnchanged') : ''} onChange={(e) => set('password', e.target.value)} />}
          {errors.secret && <span className="text-xs text-hud-danger">{t('settings.required')}</span>}</label>
      </>}
      {text('monitoredServices', { hint: t('settings.servicesHint'), placeholder: 'Spooler, W32Time, MSSQLSERVER, W3SVC, DNS, NTDS' })}
      {check('alertOnAllAutoServices')}
      {text('pollingIntervalSec', { type: 'number', error: 'pollingIntervalSec' })}
      {text('updatesCheckIntervalHours', { type: 'number', error: 'updatesCheckIntervalHours' })}

      {winrm && (
        <details className="rounded border border-hud-border p-3 text-sm" data-testid="win-prepare">
          <summary className="cursor-pointer text-hud-primary">{t('prepare.title')}</summary>
          <div className="mt-3 flex flex-col gap-3">
            <p className="text-xs text-hud-muted">{t('prepare.intro', { account: DEFAULT_ACCOUNT, name: configName })}</p>
            <ul className="list-disc space-y-1 pl-5 text-xs text-hud-warn">
              <li>{t('prepare.reqVersion')}</li><li>{t('prepare.reqFirewall')}</li><li>{t('prepare.reqHttp')}</li><li>{t('prepare.reqDc')}</li>
            </ul>
            <label className="flex flex-col gap-1"><span className="hud-label">{t('prepare.password', { account: DEFAULT_ACCOUNT })}</span>
              <input className={`${inputClass} font-mono`} data-testid="win-prepare-password" type="text" autoComplete="off" spellCheck={false} value={svcPassword} onChange={(e) => { setSvcPassword(e.target.value); setCopied('idle'); }} />
              {svcPassword && !isUsablePassword(svcPassword) && <span className="text-xs text-hud-danger">{t('prepare.passwordRule')}</span>}</label>
            <div className="flex flex-wrap gap-2">
              <Button type="button" data-testid="win-prepare-generate" onClick={() => { setSvcPassword(generatePassword()); setCopied('idle'); }}>{t('prepare.generate')}</Button>
              <Button type="button" data-testid="win-prepare-copy" variant="primary" disabled={!canCopy} onClick={() => void copyScript()}>{t('prepare.copy')}</Button>
              <Button type="button" data-testid="win-prepare-use" disabled={!isUsablePassword(svcPassword) || vault.covers('password')} onClick={usePassword}>{t('prepare.use')}</Button>
            </div>
            <p role="status" className={`text-xs ${copied === 'fail' ? 'text-hud-danger' : 'text-hud-ok'}`} data-testid="win-prepare-status">{copied === 'ok' ? t('prepare.copied') : copied === 'fail' ? t('prepare.copyFailed') : ''}</p>
          </div>
        </details>)}

      <div className="flex flex-wrap items-start gap-3">
        <Button type="button" data-testid="win-test" disabled={errors.host || errors.username || errors.port || test.state === 'running'} onClick={() => void runTest()}>{test.state === 'running' ? t('settings.testing') : t('settings.test')}</Button>
        <div role="status" className="flex min-w-0 flex-col items-start gap-1 text-sm" data-testid="win-test-result">
          {test.state === 'done' && (test.ok ? (
            <>
              <span className="text-hud-ok">{t('settings.testOk', { host: test.hostname ?? '—', os: test.os ?? '—', build: test.build ?? '—' })}</span>
              {test.detail && <>
                <span className="hud-label text-hud-warn">{t('settings.testDetail')}</span>
                <pre className="max-w-full select-text overflow-auto whitespace-pre-wrap rounded border border-hud-warn bg-hud-bg p-2 font-mono text-xs" data-testid="win-test-detail">{test.detail}</pre>
              </>}
              {test.fingerprint && !(winrm ? f.winrmCertSha256 : f.sshHostKeySha256) && <Button type="button" data-testid="win-pin" className="break-all" onClick={() => set(winrm ? 'winrmCertSha256' : 'sshHostKeySha256', test.fingerprint ?? '')}>{t('settings.pin', { fp: test.fingerprint })}</Button>}
            </>) : <>
              <span className="text-hud-danger">{t('settings.testFail', { reason: errText(t, test.error ?? 'error') })}</span>
              {test.detail && <>
                <span className="hud-label">{t('settings.testDetail')}</span>
                <pre className="max-w-full select-text overflow-auto whitespace-pre-wrap rounded border border-hud-border bg-hud-bg p-2 font-mono text-xs" data-testid="win-test-detail">{test.detail}</pre>
              </>}
            </>)}
          {test.state === 'fail' && <span className="text-hud-danger">{t('settings.testFail', { reason: errText(t, test.reason) })}</span>}
        </div>
      </div>
      {err && <p role="alert" className="text-sm text-hud-danger">{err}</p>}
      <div className="flex justify-end gap-2"><Button type="button" onClick={onClose}>{t('cancel')}</Button><Button type="submit" variant="primary" disabled={invalid || vault.incomplete || saving}>{t('save')}</Button></div>
    </form>
  );
}
