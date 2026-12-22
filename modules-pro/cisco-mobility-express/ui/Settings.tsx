// Formulaire d'instance personnalisé (autoGenerateFromSchema = false) : test de connexion qui affiche l'AP maître détecté.
// Secrets jamais pré-remplis : un champ vide à l'édition conserve la valeur stockée.
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass, type SettingsProps, CredentialSourcePicker, useVaultBindings } from '@ologicos/sdk';
import { errText } from './useCme';

const LEVELS = ['noAuthNoPriv', 'authNoPriv', 'authPriv'] as const;
const HOST = /^[A-Za-z0-9.:-]{1,253}$/;
interface Form {
  instanceName: string; host: string; sshPort: string; sshHostKeySha256: string; username: string; password: string; snmpEnabled: boolean; snmpVersion: string; snmpPort: string;
  snmpCommunity: string; snmpV3User: string; snmpV3Level: string; snmpV3AuthKey: string; snmpV3PrivKey: string; pollingIntervalSec: string;
}
interface Probe { ok: boolean; error?: string; aireosVersion?: string | null; masterAp?: string | null; apCount?: number | null }
type Test = { state: 'idle' | 'running' } | ({ state: 'done' } & Probe) | { state: 'fail'; reason: string };

export default function Settings({ moduleId, instance, defaults, onClose }: SettingsProps) {
  const { t } = useTranslation('mod:cisco-mobility-express');
  const c = instance?.config ?? defaults?.config ?? {};
  const [f, setF] = useState<Form>({
    instanceName: instance?.name ?? defaults?.name ?? '', host: String(c.host ?? ''), sshPort: String(c.sshPort ?? 22), sshHostKeySha256: String(c.sshHostKeySha256 ?? ''), username: String(c.username ?? 'admin'), password: '',
    snmpEnabled: c.snmpEnabled === true, snmpVersion: String(c.snmpVersion ?? 'v2c'), snmpPort: String(c.snmpPort ?? 161), snmpCommunity: '', snmpV3User: String(c.snmpV3User ?? ''),
    snmpV3Level: String(c.snmpV3Level ?? 'authPriv'), snmpV3AuthKey: '', snmpV3PrivKey: '', pollingIntervalSec: String(c.pollingIntervalSec ?? 30),
  });
  const [test, setTest] = useState<Test>({ state: 'idle' });
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const vault = useVaultBindings(instance);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((cur) => ({ ...cur, [k]: v }));
  const poll = Number(f.pollingIntervalSec);
  const portOk = (v: string) => Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 65535;
  const errors = {
    instanceName: !f.instanceName.trim(), host: !HOST.test(f.host.trim()), sshPort: !portOk(f.sshPort), username: !vault.covers('username') && !f.username.trim(), snmpPort: f.snmpEnabled && !portOk(f.snmpPort),
    pollingIntervalSec: !Number.isFinite(poll) || poll < 10 || poll > 3600, password: !vault.covers('password') && !instance && !f.password,
  };
  const invalid = Object.values(errors).some(Boolean);

  const secrets = () => ({ ...(f.password ? { password: f.password } : {}), ...(f.snmpCommunity ? { snmpCommunity: f.snmpCommunity } : {}), ...(f.snmpV3AuthKey ? { snmpV3AuthKey: f.snmpV3AuthKey } : {}), ...(f.snmpV3PrivKey ? { snmpV3PrivKey: f.snmpV3PrivKey } : {}) });
  const plain = () => ({
    host: f.host.trim(), sshPort: Number(f.sshPort), username: f.username.trim(), snmpEnabled: f.snmpEnabled, ...(f.sshHostKeySha256.trim() ? { sshHostKeySha256: f.sshHostKeySha256.trim() } : {}),
    ...(f.snmpEnabled ? { snmpVersion: f.snmpVersion, snmpPort: Number(f.snmpPort), ...(f.snmpVersion === 'v3' ? { snmpV3User: f.snmpV3User.trim(), snmpV3Level: f.snmpV3Level } : {}) } : {}),
  });

  const runTest = async () => {
    setTest({ state: 'running' });
    const body = { instanceId: instance?.id, host: f.host.trim(), sshPort: Number(f.sshPort), username: f.username.trim(), ...(f.password ? { password: f.password } : {}), ...(f.sshHostKeySha256.trim() ? { sshHostKeySha256: f.sshHostKeySha256.trim() } : {}) };
    try { setTest({ state: 'done', ...(await apiFetch<Probe>(`/api/modules/${moduleId}/test-connection`, { method: 'POST', json: { ...body, ...vault.testPayload() } })) }); }
    catch (e) { setTest({ state: 'fail', reason: e instanceof ApiError ? e.message : 'error' }); }
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (invalid || vault.incomplete) return;
    setSaving(true); setErr(null);
    try {
      const body = { name: f.instanceName.trim(), config: { instanceName: f.instanceName.trim(), pollingIntervalSec: poll, ...plain(), ...secrets() } };
      if (instance) await apiFetch(`/api/instances/${instance.id}`, { method: 'PATCH', json: { ...body, ...vault.payload() } });
      else await apiFetch('/api/instances', { method: 'POST', json: { moduleId, ...body, ...vault.payload() } });
      onClose();
    } catch (x) { setErr(x instanceof ApiError ? x.message : t('settings.saveError')); setSaving(false); }
  };

  const msg = (k: keyof typeof errors) => (k === 'pollingIntervalSec' ? t('settings.range', { min: 10, max: 3600 }) : k.endsWith('Port') ? t('settings.range', { min: 1, max: 65535 }) : t('settings.required'));
  const field = (k: keyof Form & keyof typeof errors, type = 'text') => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      <input className={inputClass} type={type} value={f[k] as string} onChange={(e) => set(k, e.target.value)} aria-invalid={errors[k]} />
      {errors[k] && <span className="text-xs text-hud-danger">{msg(k)}</span>}
    </label>);
  const plainField = (k: keyof Form) => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span><input className={inputClass} value={f[k] as string} onChange={(e) => set(k, e.target.value)} /></label>);
  const secret = (k: 'password' | 'snmpCommunity' | 'snmpV3AuthKey' | 'snmpV3PrivKey') => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      <input className={inputClass} type="password" autoComplete="off" value={f[k]} aria-invalid={k === 'password' ? errors.password : undefined} placeholder={instance ? t('settings.secretUnchanged') : ''} onChange={(e) => set(k, e.target.value)} />
      {k === 'password' && errors.password && <span className="text-xs text-hud-danger">{t('settings.required')}</span>}</label>);

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3" data-testid="cme-settings">
      {field('instanceName')}<CredentialSourcePicker vault={vault} />{field('host')}{field('sshPort', 'number')}{plainField('sshHostKeySha256')}{!vault.covers('username') && field('username')}{!vault.covers('password') && secret('password')}
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" data-testid="cme-snmp-enabled" checked={f.snmpEnabled} onChange={(e) => set('snmpEnabled', e.target.checked)} />{t('module.fields.snmpEnabled')}</label>
      {f.snmpEnabled && (
        <>
          <p className="text-xs text-hud-muted">{t('settings.snmpHint')}</p>
          <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.snmpVersion')}</span>
            <select className={inputClass} value={f.snmpVersion} onChange={(e) => set('snmpVersion', e.target.value)}><option value="v2c">v2c</option><option value="v3">v3</option></select></label>
          {field('snmpPort', 'number')}
          {vault.covers('snmpV3User') ? null : f.snmpVersion === 'v2c' ? secret('snmpCommunity') : (
            <>
              {plainField('snmpV3User')}
              <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.snmpV3Level')}</span>
                <select className={inputClass} value={f.snmpV3Level} onChange={(e) => set('snmpV3Level', e.target.value)}>{LEVELS.map((l) => <option key={l} value={l}>{l}</option>)}</select></label>
              {f.snmpV3Level !== 'noAuthNoPriv' && secret('snmpV3AuthKey')}{f.snmpV3Level === 'authPriv' && secret('snmpV3PrivKey')}
            </>)}
        </>)}
      {field('pollingIntervalSec', 'number')}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" data-testid="cme-test" disabled={errors.host || errors.username || errors.sshPort || test.state === 'running'} onClick={() => void runTest()}>{test.state === 'running' ? t('settings.testing') : t('settings.test')}</Button>
        <div role="status" className="flex flex-col text-sm" data-testid="cme-test-result">
          {test.state === 'done' && (test.ok ? (
            <>
              <span className="text-hud-ok">{t('settings.testOk', { version: test.aireosVersion ?? '—' })}</span>
              <span data-testid="cme-test-master">{test.masterAp ? t('settings.testMaster', { name: test.masterAp }) : t('settings.testMasterUnknown')}</span>
              {test.apCount !== null && test.apCount !== undefined && <span>{t('settings.testAps', { count: test.apCount })}</span>}
            </>) : <span className="text-hud-danger">{t('settings.testFail', { reason: errText(t, test.error ?? 'error') })}</span>)}
          {test.state === 'fail' && <span className="text-hud-danger">{t('settings.testFail', { reason: errText(t, test.reason) })}</span>}
        </div>
      </div>
      {err && <p role="alert" className="text-sm text-hud-danger">{err}</p>}
      <div className="flex justify-end gap-2"><Button type="button" onClick={onClose}>{t('cancel')}</Button><Button type="submit" variant="primary" disabled={invalid || vault.incomplete || saving}>{t('save')}</Button></div>
    </form>
  );
}
