// Formulaire d'instance personnalisé (autoGenerateFromSchema = false) : modèle choisi dans le Gestionnaire, test de connexion.
// Secrets jamais pré-remplis : un champ vide à l'édition conserve la valeur stockée.
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass, type SettingsProps, CredentialSourcePicker, useVaultBindings } from '@ologicos/sdk';
import CapabilityBadges from './components/CapabilityBadges';
import { errText, useModels } from './useNetworkDevices';

const PRIORITIES = ['ssh+snmp', 'snmp-only', 'telnet+snmp'] as const;
const LEVELS = ['noAuthNoPriv', 'authNoPriv', 'authPriv'] as const;
const HOST = /^[A-Za-z0-9.:-]{1,253}$/;
interface Form {
  instanceName: string; modelId: string; host: string; protocolPriority: string; sshPort: string; telnetPort: string; sshHostKeySha256: string; username: string; password: string; enablePassword: string;
  snmpVersion: string; snmpPort: string; snmpCommunity: string; snmpV3User: string; snmpV3Level: string; snmpV3AuthKey: string; snmpV3PrivKey: string; pollingIntervalSec: string;
}
interface Probe { ok: boolean; error?: string; snmp: { ok: boolean; sysDescr?: string; error?: string } | null; cli: { ok: boolean; privileged?: boolean; error?: string } | null }
type Test = { state: 'idle' | 'running' } | ({ state: 'done' } & Probe) | { state: 'fail'; reason: string };

export default function Settings({ moduleId, instance, defaults, onClose }: SettingsProps) {
  const { t } = useTranslation('mod:network-devices');
  const { models } = useModels();
  const c = instance?.config ?? defaults?.config ?? {};
  const [f, setF] = useState<Form>({
    instanceName: instance?.name ?? defaults?.name ?? '', modelId: String(c.modelId ?? ''), host: String(c.host ?? ''), protocolPriority: String(c.protocolPriority ?? 'ssh+snmp'), sshPort: String(c.sshPort ?? 22), telnetPort: String(c.telnetPort ?? 23),
    sshHostKeySha256: String(c.sshHostKeySha256 ?? ''), username: String(c.username ?? ''), password: '', enablePassword: '', snmpVersion: String(c.snmpVersion ?? 'v2c'), snmpPort: String(c.snmpPort ?? 161), snmpCommunity: '',
    snmpV3User: String(c.snmpV3User ?? ''), snmpV3Level: String(c.snmpV3Level ?? 'authPriv'), snmpV3AuthKey: '', snmpV3PrivKey: '', pollingIntervalSec: String(c.pollingIntervalSec ?? 30),
  });
  const [test, setTest] = useState<Test>({ state: 'idle' });
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const vault = useVaultBindings(instance);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((cur) => ({ ...cur, [k]: v }));
  const model = models.find((m) => m.modelId === f.modelId);
  const cli = f.protocolPriority !== 'snmp-only';
  const poll = Number(f.pollingIntervalSec);
  const portOk = (v: string) => Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 65535;
  const errors = {
    instanceName: !f.instanceName.trim(), modelId: !f.modelId, host: !HOST.test(f.host.trim()), sshPort: !portOk(f.sshPort), telnetPort: !portOk(f.telnetPort), snmpPort: !portOk(f.snmpPort),
    pollingIntervalSec: !Number.isFinite(poll) || poll < 10 || poll > 3600, username: cli && f.protocolPriority === 'ssh+snmp' && !vault.covers('username') && !f.username.trim(),
  };
  const invalid = Object.values(errors).some(Boolean);

  // Les secrets vides sont omis : le cœur conserve la valeur stockée.
  const secrets = () => ({ ...(f.password ? { password: f.password } : {}), ...(f.enablePassword ? { enablePassword: f.enablePassword } : {}), ...(f.snmpCommunity ? { snmpCommunity: f.snmpCommunity } : {}), ...(f.snmpV3AuthKey ? { snmpV3AuthKey: f.snmpV3AuthKey } : {}), ...(f.snmpV3PrivKey ? { snmpV3PrivKey: f.snmpV3PrivKey } : {}) });
  const plain = () => ({
    host: f.host.trim(), modelId: f.modelId, protocolPriority: f.protocolPriority, sshPort: Number(f.sshPort), telnetPort: Number(f.telnetPort), snmpPort: Number(f.snmpPort), username: f.username.trim(),
    snmpVersion: f.snmpVersion, ...(f.sshHostKeySha256.trim() ? { sshHostKeySha256: f.sshHostKeySha256.trim() } : {}), ...(f.snmpVersion === 'v3' ? { snmpV3User: f.snmpV3User.trim(), snmpV3Level: f.snmpV3Level } : {}),
  });

  const runTest = async () => {
    setTest({ state: 'running' });
    try { setTest({ state: 'done', ...(await apiFetch<Probe>(`/api/modules/${moduleId}/test-connection`, { method: 'POST', json: { instanceId: instance?.id, ...vault.testPayload(), ...plain(), ...secrets() } })) }); }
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
      <input className={inputClass} type={type} value={f[k]} onChange={(e) => set(k, e.target.value)} aria-invalid={errors[k]} />
      {errors[k] && <span className="text-xs text-hud-danger">{msg(k)}</span>}
    </label>);
  const plainField = (k: keyof Form, type = 'text') => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span><input className={inputClass} type={type} value={f[k]} onChange={(e) => set(k, e.target.value)} /></label>);
  const secret = (k: 'password' | 'enablePassword' | 'snmpCommunity' | 'snmpV3AuthKey' | 'snmpV3PrivKey') => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      <input className={inputClass} type="password" autoComplete="off" value={f[k]} placeholder={instance ? t('settings.secretUnchanged') : k === 'snmpCommunity' ? 'public' : ''} onChange={(e) => set(k, e.target.value)} /></label>);

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3" data-testid="nd-settings">
      {field('instanceName')}<CredentialSourcePicker vault={vault} />
      <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.modelId')}</span>
        <select className={inputClass} data-testid="nd-settings-model" value={f.modelId} aria-invalid={errors.modelId} onChange={(e) => set('modelId', e.target.value)}>
          <option value="">{t('settings.chooseModel')}</option>
          {models.map((m) => <option key={m.modelId} value={m.modelId}>{m.vendor} {m.modelName} — {t(`deviceType.${m.deviceType}`)}</option>)}
        </select>
        {errors.modelId && <span className="text-xs text-hud-danger">{t('settings.required')}</span>}
      </label>
      {model && <CapabilityBadges caps={model.capabilities} />}
      {field('host')}
      <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.protocolPriority')}</span>
        <select className={inputClass} value={f.protocolPriority} onChange={(e) => set('protocolPriority', e.target.value)}>{PRIORITIES.map((p) => <option key={p} value={p}>{t(`protocols.${p}`)}</option>)}</select></label>
      {f.protocolPriority === 'ssh+snmp' && field('sshPort', 'number')}
      {f.protocolPriority === 'telnet+snmp' && field('telnetPort', 'number')}
      {f.protocolPriority === 'telnet+snmp' && <p className="text-xs text-hud-warn">{t('settings.telnetWarning')}</p>}
      {f.protocolPriority === 'ssh+snmp' && plainField('sshHostKeySha256')}
      {cli && <>{!vault.covers('username') && field('username')}{!vault.covers('password') && secret('password')}{secret('enablePassword')}</>}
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
      {field('pollingIntervalSec', 'number')}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" data-testid="nd-test" disabled={errors.host || errors.modelId || test.state === 'running'} onClick={() => void runTest()}>{test.state === 'running' ? t('settings.testing') : t('settings.test')}</Button>
        <div role="status" className="flex flex-col text-sm" data-testid="nd-test-result">
          {test.state === 'done' && (
            <>
              {test.error && <span className="text-hud-danger">{t('settings.testFail', { reason: errText(t, test.error) })}</span>}
              {test.snmp && <span className={test.snmp.ok ? 'text-hud-ok' : 'text-hud-danger'}>{test.snmp.ok ? t('settings.snmpOk', { descr: test.snmp.sysDescr ?? '' }) : t('settings.snmpFail', { reason: errText(t, test.snmp.error ?? 'error') })}</span>}
              {test.cli && <span className={test.cli.ok ? 'text-hud-ok' : 'text-hud-danger'}>{test.cli.ok ? t(test.cli.privileged ? 'settings.cliOkPriv' : 'settings.cliOk') : t('settings.cliFail', { reason: errText(t, test.cli.error ?? 'error') })}</span>}
            </>)}
          {test.state === 'fail' && <span className="text-hud-danger">{t('settings.testFail', { reason: errText(t, test.reason) })}</span>}
        </div>
      </div>
      {err && <p role="alert" className="text-sm text-hud-danger">{err}</p>}
      <div className="flex justify-end gap-2"><Button type="button" onClick={onClose}>{t('cancel')}</Button><Button type="submit" variant="primary" disabled={invalid || vault.incomplete || saving}>{t('save')}</Button></div>
    </form>
  );
}
