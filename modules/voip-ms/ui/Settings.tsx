// Formulaire d'instance personnalisé : test de connexion avec affichage de l'IP à autoriser dans VoIP.ms.
// Le mot de passe API n'est jamais pré-rempli : un champ vide à l'édition conserve la valeur stockée.
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass, type SettingsProps, CredentialSourcePicker, useVaultBindings } from '@ologicos/sdk';

interface Form { instanceName: string; apiUsername: string; apiPassword: string; defaultDid: string; lowBalanceThreshold: string; enableSmsPolling: boolean; pollingIntervalSec: string; webhookToken: string }
type Test = { state: 'idle' | 'running' } | { state: 'ok'; balance: number; dids: number; smsDids: number } | { state: 'fail'; error: string; ip?: string | null };
const newToken = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, '0')).join('');

export default function Settings({ moduleId, instance, onClose }: SettingsProps) {
  const { t, i18n } = useTranslation('mod:voip-ms');
  const c = instance?.config ?? {};
  const [f, setF] = useState<Form>({
    instanceName: instance?.name ?? '', apiUsername: String(c.apiUsername ?? ''), apiPassword: '', defaultDid: String(c.defaultDid ?? ''),
    lowBalanceThreshold: String(c.lowBalanceThreshold ?? 10), enableSmsPolling: c.enableSmsPolling !== false, pollingIntervalSec: String(c.pollingIntervalSec ?? 60), webhookToken: '',
  });
  const [test, setTest] = useState<Test>({ state: 'idle' });
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const vault = useVaultBindings(instance);
  const [shownToken, setShownToken] = useState<string | null>(null);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((cur) => ({ ...cur, [k]: v }));

  const low = Number(f.lowBalanceThreshold); const poll = Number(f.pollingIntervalSec);
  const errors = {
    instanceName: !f.instanceName.trim(), apiUsername: !vault.covers('apiUsername') && !f.apiUsername.trim(), apiPassword: !vault.covers('apiPassword') && !instance && !f.apiPassword.trim(),
    defaultDid: !!f.defaultDid.trim() && !/^[2-9]\d{2}[2-9]\d{6}$/.test(f.defaultDid.replace(/\D/g, '')),
    lowBalanceThreshold: !Number.isFinite(low) || low < 1 || low > 500, pollingIntervalSec: !Number.isFinite(poll) || poll < 30 || poll > 3600,
  };
  const invalid = Object.values(errors).some(Boolean);
  const config = () => ({
    instanceName: f.instanceName.trim(), apiUsername: f.apiUsername.trim(), defaultDid: f.defaultDid.replace(/\D/g, ''), lowBalanceThreshold: low,
    enableSmsPolling: f.enableSmsPolling, pollingIntervalSec: poll,
    ...(f.apiPassword.trim() ? { apiPassword: f.apiPassword } : {}), ...(f.webhookToken ? { webhookToken: f.webhookToken } : {}),
  });

  const runTest = async () => {
    setTest({ state: 'running' });
    try {
      const r = await apiFetch<{ ok: boolean; balance?: number; didCount?: number; smsDidCount?: number; error?: string; ip?: string | null }>(`/api/modules/${moduleId}/test-connection`, {
        method: 'POST', json: { instanceId: instance?.id, ...vault.testPayload(), apiUsername: f.apiUsername.trim(), ...(f.apiPassword ? { apiPassword: f.apiPassword } : {}) },
      });
      setTest(r.ok ? { state: 'ok', balance: r.balance ?? 0, dids: r.didCount ?? 0, smsDids: r.smsDidCount ?? 0 } : { state: 'fail', error: r.error ?? 'error', ip: r.ip });
    } catch (e) { setTest({ state: 'fail', error: e instanceof ApiError ? e.message : 'error' }); }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (invalid || vault.incomplete) return;
    setSaving(true); setErr(null);
    try {
      const body = { name: f.instanceName.trim(), config: config() };
      if (instance) await apiFetch(`/api/instances/${instance.id}`, { method: 'PATCH', json: { ...body, ...vault.payload() } });
      else await apiFetch('/api/instances', { method: 'POST', json: { moduleId, ...body, ...vault.payload() } });
      onClose();
    } catch (x) { setErr(x instanceof ApiError ? x.message : t('settings.saveError')); setSaving(false); }
  };

  const text = (k: 'instanceName' | 'apiUsername' | 'defaultDid' | 'lowBalanceThreshold' | 'pollingIntervalSec', type = 'text') => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      <input className={inputClass} type={type} value={f[k]} onChange={(e) => set(k, e.target.value)} aria-invalid={errors[k]} placeholder={k === 'defaultDid' ? '4185550199' : undefined} />
      {errors[k] && <span className="text-xs text-hud-danger">{k === 'lowBalanceThreshold' ? t('settings.range', { min: 1, max: 500 }) : k === 'pollingIntervalSec' ? t('settings.range', { min: 30, max: 3600 }) : k === 'defaultDid' ? t('settings.didFormat') : t('settings.required')}</span>}
    </label>
  );
  const hookUrl = instance ? `${window.location.origin}/api/modules/${moduleId}/webhook/${instance.id}/sms?token=<${t('settings.token')}>` : null;

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3" data-testid="voipms-settings">
      {text('instanceName')}<CredentialSourcePicker vault={vault} />{!vault.covers('apiUsername') && text('apiUsername')}
      {!vault.covers('apiPassword') && (
      <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.apiPassword')}</span>
        <input className={inputClass} type="password" autoComplete="off" value={f.apiPassword} placeholder={instance ? t('settings.secretUnchanged') : ''} onChange={(e) => set('apiPassword', e.target.value)} aria-invalid={errors.apiPassword} />
        {errors.apiPassword && <span className="text-xs text-hud-danger">{t('settings.required')}</span>}
      </label>
      )}
      {text('defaultDid')}{text('lowBalanceThreshold', 'number')}
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.enableSmsPolling} onChange={(e) => set('enableSmsPolling', e.target.checked)} />{t('module.fields.enableSmsPolling')}</label>
      {text('pollingIntervalSec', 'number')}
      <div className="flex flex-col gap-1 text-sm">
        <span className="hud-label">{t('module.fields.webhookToken')}</span>
        <div className="flex items-center gap-2">
          <Button type="button" onClick={() => { const tk = newToken(); set('webhookToken', tk); setShownToken(tk); }}>{t(instance ? 'settings.rotateToken' : 'settings.generateToken')}</Button>
          <span className="text-xs text-hud-muted">{instance ? t('settings.tokenKept') : t('settings.tokenOptional')}</span>
        </div>
        {shownToken && <code className="break-all rounded border border-hud-border p-1 text-xs" data-testid="voipms-token">{shownToken}</code>}
        {hookUrl && <p className="text-xs text-hud-muted">{t('settings.webhookHelp')} <code className="break-all">{hookUrl}</code></p>}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" disabled={errors.apiUsername || test.state === 'running' || (!vault.covers('apiPassword') && !instance && !f.apiPassword)} onClick={() => void runTest()}>
          {test.state === 'running' ? t('settings.testing') : t('settings.test')}
        </Button>
        <span role="status" className={`text-sm ${test.state === 'ok' ? 'text-hud-ok' : 'text-hud-danger'}`}>
          {test.state === 'ok' && t('settings.testOk', { balance: test.balance.toLocaleString(i18n.language, { style: 'currency', currency: 'USD' }), dids: test.dids, smsDids: test.smsDids })}
          {test.state === 'fail' && t('settings.testFail', { reason: t(`errors.${test.error}`, { defaultValue: test.error }) })}
        </span>
      </div>
      {test.state === 'fail' && test.error === 'ip_not_enabled' && (
        <p role="alert" className="rounded border border-hud-warn p-2 text-sm text-hud-warn" data-testid="voipms-ip-hint">
          {test.ip ? t('settings.ipHint', { ip: test.ip }) : t('settings.ipHintUnknown')}
        </p>
      )}
      {err && <p role="alert" className="text-sm text-hud-danger">{err}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onClose}>{t('cancel')}</Button>
        <Button type="submit" variant="primary" disabled={invalid || vault.incomplete || saving}>{t('save')}</Button>
      </div>
    </form>
  );
}
