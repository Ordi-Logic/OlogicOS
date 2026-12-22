// Formulaire d'instance personnalisé (autoGenerateFromSchema = false) : ajoute le test de connexion.
// Secrets jamais pré-remplis : un champ vide à l'édition conserve la valeur stockée.
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass, type SettingsProps, CredentialSourcePicker, useVaultBindings } from '@ologicos/sdk';

interface Form { instanceName: string; baseUrl: string; username: string; password: string; ignoreSslErrors: boolean; pollingIntervalSec: string; protectionPauseAlertMin: string }
type Test = { state: 'idle' | 'running' } | { state: 'ok'; version: string | null; protectionEnabled: boolean; dnsPort: number | null } | { state: 'fail'; reason: string };
const validUrl = (v: string) => { try { const u = new URL(v.trim()); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password && !u.search && !u.hash; } catch { return false; } };

export default function Settings({ moduleId, instance, defaults, onClose }: SettingsProps) {
  const { t } = useTranslation('mod:adguard-home');
  const c = instance?.config ?? defaults?.config ?? {};
  const [f, setF] = useState<Form>({
    instanceName: instance?.name ?? defaults?.name ?? '', baseUrl: String(c.baseUrl ?? ''), username: String(c.username ?? ''), password: '',
    ignoreSslErrors: c.ignoreSslErrors !== false, pollingIntervalSec: String(c.pollingIntervalSec ?? 15), protectionPauseAlertMin: String(c.protectionPauseAlertMin ?? 30),
  });
  const [test, setTest] = useState<Test>({ state: 'idle' });
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const vault = useVaultBindings(instance);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((cur) => ({ ...cur, [k]: v }));

  const poll = Number(f.pollingIntervalSec); const pause = Number(f.protectionPauseAlertMin);
  const errors = {
    instanceName: !f.instanceName.trim(), baseUrl: !validUrl(f.baseUrl), username: !vault.covers('username') && !f.username.trim(),
    pollingIntervalSec: !Number.isFinite(poll) || poll < 5 || poll > 3600,
    protectionPauseAlertMin: !Number.isFinite(pause) || pause < 1 || pause > 1440,
    password: !vault.covers('password') && !instance && !f.password,
  };
  const invalid = Object.values(errors).some(Boolean);

  const config = () => ({
    instanceName: f.instanceName.trim(), baseUrl: f.baseUrl.trim(), username: f.username.trim(), ignoreSslErrors: f.ignoreSslErrors, pollingIntervalSec: poll, protectionPauseAlertMin: pause,
    ...(f.password ? { password: f.password } : {}),
  });

  const runTest = async () => {
    setTest({ state: 'running' });
    try {
      const r = await apiFetch<{ ok: boolean; version?: string | null; protectionEnabled?: boolean; dnsPort?: number | null; error?: string }>(`/api/modules/${moduleId}/test-connection`, {
        method: 'POST',
        json: { instanceId: instance?.id, ...vault.testPayload(), baseUrl: f.baseUrl.trim(), username: f.username.trim(), ignoreSslErrors: f.ignoreSslErrors, ...(f.password ? { password: f.password } : {}) },
      });
      setTest(r.ok ? { state: 'ok', version: r.version ?? null, protectionEnabled: r.protectionEnabled !== false, dnsPort: r.dnsPort ?? null } : { state: 'fail', reason: t(`errors.${r.error}`, { defaultValue: r.error ?? t('errors.error') }) });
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

  const field = (k: 'instanceName' | 'baseUrl' | 'username' | 'pollingIntervalSec' | 'protectionPauseAlertMin', type = 'text') => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      <input className={inputClass} type={type} value={f[k]} onChange={(e) => set(k, e.target.value)} aria-invalid={errors[k]} placeholder={k === 'baseUrl' ? 'http://192.168.10.10:3000' : undefined} />
      {errors[k] && <span className="text-xs text-hud-danger">{k === 'pollingIntervalSec' ? t('settings.range', { min: 5, max: 3600 }) : k === 'protectionPauseAlertMin' ? t('settings.range', { min: 1, max: 1440 }) : k === 'baseUrl' ? t('settings.urlFormat') : t('settings.required')}</span>}
    </label>
  );

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3" data-testid="adguard-settings">
      {field('instanceName')}<CredentialSourcePicker vault={vault} />{field('baseUrl')}{!vault.covers('username') && field('username')}
      {!vault.covers('password') && (
      <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.password')}</span>
        <input className={inputClass} type="password" autoComplete="off" value={f.password} placeholder={instance ? t('settings.secretUnchanged') : ''} onChange={(e) => set('password', e.target.value)} aria-invalid={errors.password} />
        {errors.password && <span className="text-xs text-hud-danger">{t('settings.required')}</span>}
      </label>
      )}
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.ignoreSslErrors} onChange={(e) => set('ignoreSslErrors', e.target.checked)} />{t('module.fields.ignoreSslErrors')}</label>
      {field('pollingIntervalSec', 'number')}{field('protectionPauseAlertMin', 'number')}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" disabled={errors.baseUrl || test.state === 'running' || (!instance && (errors.password || errors.username))} onClick={() => void runTest()}>
          {test.state === 'running' ? t('settings.testing') : t('settings.test')}
        </Button>
        <span role="status" className={`text-sm ${test.state === 'ok' ? 'text-hud-ok' : 'text-hud-danger'}`}>
          {test.state === 'ok' && t('settings.testOk', { version: test.version ?? '—', protection: t(test.protectionEnabled ? 'protection.on' : 'protection.off'), port: test.dnsPort ?? '—' })}
          {test.state === 'fail' && t('settings.testFail', { reason: test.reason })}
        </span>
      </div>
      {err && <p role="alert" className="text-sm text-hud-danger">{err}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onClose}>{t('cancel')}</Button>
        <Button type="submit" variant="primary" disabled={invalid || vault.incomplete || saving}>{t('save')}</Button>
      </div>
    </form>
  );
}
