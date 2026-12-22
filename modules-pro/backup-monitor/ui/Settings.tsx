// Formulaire d'instance personnalisé : champs conditionnels selon providerType + test de connexion.
// Secrets jamais pré-remplis : un champ vide à l'édition conserve la valeur stockée. Le jeton webhook est
// généré ici (aléatoire cryptographique), affiché UNE fois, puis enregistré comme secret chiffré.
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass, type SettingsProps, CredentialSourcePicker, useVaultBindings } from '@ologicos/sdk';

type Provider = 'pbs' | 'pve-backup' | 'truenas-sync' | 'webhook-push';
interface Form { instanceName: string; providerType: Provider; baseUrl: string; apiTokenId: string; apiTokenSecret: string; ignoreSslErrors: boolean; maxBackupAgeHours: string; pollingIntervalSec: string }
type Test = { state: 'idle' | 'running' } | { state: 'ok'; detail: string } | { state: 'fail'; reason: string };
const TOKEN_ID = /^[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9._-]{1,64}![A-Za-z0-9._-]{1,64}$/;
const newToken = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');

export default function Settings({ moduleId, instance, defaults, onClose }: SettingsProps) {
  const { t } = useTranslation('mod:backup-monitor');
  const c = instance?.config ?? defaults?.config ?? {};
  const [f, setF] = useState<Form>({
    instanceName: instance?.name ?? defaults?.name ?? '', providerType: (c.providerType as Provider) ?? 'pbs', baseUrl: String(c.baseUrl ?? ''), apiTokenId: String(c.apiTokenId ?? ''), apiTokenSecret: '',
    ignoreSslErrors: c.ignoreSslErrors !== false, maxBackupAgeHours: String(c.maxBackupAgeHours ?? 26), pollingIntervalSec: String(c.pollingIntervalSec ?? 120),
  });
  const [test, setTest] = useState<Test>({ state: 'idle' });
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const vault = useVaultBindings(instance);
  const [shown, setShown] = useState<string | null>(null);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((cur) => ({ ...cur, [k]: v }));

  const push = f.providerType === 'webhook-push'; const tn = f.providerType === 'truenas-sync';
  const age = Number(f.maxBackupAgeHours); const poll = Number(f.pollingIntervalSec);
  const errors = {
    instanceName: !f.instanceName.trim(),
    baseUrl: !push && !/^https?:\/\/[^\s/]+/i.test(f.baseUrl.trim()),
    apiTokenId: !push && !tn && !TOKEN_ID.test(f.apiTokenId.trim()),
    apiTokenSecret: !push && !vault.covers('apiTokenSecret') && !instance && !f.apiTokenSecret,
    maxBackupAgeHours: !Number.isFinite(age) || age < 1 || age > 720,
    pollingIntervalSec: !Number.isFinite(poll) || poll < 30 || poll > 3600,
  };
  const invalid = Object.values(errors).some(Boolean);

  const config = () => ({
    instanceName: f.instanceName.trim(), providerType: f.providerType, ignoreSslErrors: f.ignoreSslErrors, maxBackupAgeHours: age, pollingIntervalSec: poll,
    ...(push ? {} : { baseUrl: f.baseUrl.trim(), ...(tn ? {} : { apiTokenId: f.apiTokenId.trim() }) }),
    ...(f.apiTokenSecret ? { apiTokenSecret: f.apiTokenSecret } : {}),
  });

  const runTest = async () => {
    setTest({ state: 'running' });
    try {
      const r = await apiFetch<{ ok: boolean; version?: string | null; datastores?: number; jobs?: number; error?: string; mode?: string }>(`/api/modules/${moduleId}/test-connection`, {
        method: 'POST', json: { instanceId: instance?.id, ...vault.testPayload(), providerType: f.providerType, baseUrl: f.baseUrl.trim() || undefined, apiTokenId: f.apiTokenId.trim() || undefined, ignoreSslErrors: f.ignoreSslErrors, ...(f.apiTokenSecret ? { apiTokenSecret: f.apiTokenSecret } : {}) },
      });
      setTest(r.ok ? { state: 'ok', detail: r.mode === 'webhook-push' ? t('settings.testPush') : t('settings.testOk', { version: r.version ?? '—' }) } : { state: 'fail', reason: t(`errors.${r.error}`, { defaultValue: r.error ?? t('errors.error') }) });
    } catch (e) { setTest({ state: 'fail', reason: e instanceof ApiError ? e.message : t('errors.error') }); }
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

  const text = (k: 'instanceName' | 'baseUrl' | 'apiTokenId' | 'maxBackupAgeHours' | 'pollingIntervalSec', type = 'text', hint?: string) => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      <input className={inputClass} type={type} value={f[k]} onChange={(e) => set(k, e.target.value)} aria-invalid={errors[k]} placeholder={hint} />
      {errors[k] && <span className="text-xs text-hud-danger">{k === 'maxBackupAgeHours' ? t('settings.range', { min: 1, max: 720 }) : k === 'pollingIntervalSec' ? t('settings.range', { min: 30, max: 3600 }) : k === 'apiTokenId' ? t('settings.tokenFormat') : t('settings.required')}</span>}
    </label>
  );

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3" data-testid="backup-settings">
      {text('instanceName')}<CredentialSourcePicker vault={vault} />
      <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.providerType')}</span>
        <select className={inputClass} value={f.providerType} onChange={(e) => { set('providerType', e.target.value as Provider); setTest({ state: 'idle' }); }}>
          {(['pbs', 'pve-backup', 'truenas-sync', 'webhook-push'] as const).map((p) => <option key={p} value={p}>{t(`provider.${p}`)}</option>)}
        </select>
      </label>
      {!push && <>
        {text('baseUrl', 'url', tn ? 'https://nas.local' : 'https://192.168.10.45:8007')}
        {!tn && text('apiTokenId', 'text', f.providerType === 'pbs' ? 'ologicos@pbs!monitor' : 'root@pam!ologicos')}
        {!vault.covers('apiTokenSecret') && <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(tn ? 'module.fields.apiKey' : 'module.fields.apiTokenSecret')}</span>
          <input className={inputClass} type="password" autoComplete="off" value={f.apiTokenSecret} placeholder={instance ? t('settings.secretUnchanged') : ''} onChange={(e) => set('apiTokenSecret', e.target.value)} aria-invalid={errors.apiTokenSecret} />
          {errors.apiTokenSecret && <span className="text-xs text-hud-danger">{t('settings.required')}</span>}
        </label>}
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.ignoreSslErrors} onChange={(e) => set('ignoreSslErrors', e.target.checked)} />{t('module.fields.ignoreSslErrors')}</label>
      </>}
      {push && (
        <div className="flex flex-col gap-2 text-sm">
          <span className="hud-label">{t('module.fields.webhookToken')}</span>
          <Button type="button" onClick={() => { const tk = newToken(); set('apiTokenSecret', tk); setShown(tk); }}>{t(instance ? 'settings.rotateToken' : 'settings.generateToken')}</Button>
          {shown && <p role="status" className="break-all text-xs text-hud-warn">{t('settings.tokenOnce')} <code data-testid="backup-new-token">{shown}</code></p>}
          {!shown && !instance && <p className="text-xs text-hud-danger">{t('settings.tokenRequired')}</p>}
        </div>)}
      {text('maxBackupAgeHours', 'number')}{text('pollingIntervalSec', 'number')}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" disabled={test.state === 'running' || (!push && (errors.baseUrl || errors.apiTokenId || (!instance && errors.apiTokenSecret)))} onClick={() => void runTest()}>
          {test.state === 'running' ? t('settings.testing') : t('settings.test')}
        </Button>
        <span role="status" className={`text-sm ${test.state === 'ok' ? 'text-hud-ok' : 'text-hud-danger'}`}>
          {test.state === 'ok' && test.detail}{test.state === 'fail' && t('settings.testFail', { reason: test.reason })}
        </span>
      </div>
      {err && <p role="alert" className="text-sm text-hud-danger">{err}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onClose}>{t('cancel')}</Button>
        <Button type="submit" variant="primary" disabled={invalid || vault.incomplete || saving || (push && !instance && !f.apiTokenSecret && !vault.covers('apiTokenSecret'))}>{t('save')}</Button>
      </div>
    </form>
  );
}
