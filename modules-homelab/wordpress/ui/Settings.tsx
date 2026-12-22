// Formulaire d'instance personnalisé : le mot de passe d'application n'est jamais pré-rempli ;
// un champ vide à l'édition conserve la valeur stockée.
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass, type SettingsProps, CredentialSourcePicker, useVaultBindings } from '@ologicos/sdk';

interface Form { instanceName: string; baseUrl: string; username: string; appPassword: string; timeoutMs: string; pollingIntervalSec: string }
type Test = { state: 'idle' | 'running' } | { state: 'ok'; user: string; roles: string; ms: number } | { state: 'fail'; error: string };

const validUrl = (v: string) => { try { const u = new URL(v.trim()); return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password; } catch { return false; } };

export default function Settings({ moduleId, instance, onClose }: SettingsProps) {
  const { t } = useTranslation('mod:wordpress');
  const c = instance?.config ?? {};
  const [f, setF] = useState<Form>({
    instanceName: instance?.name ?? '', baseUrl: String(c.baseUrl ?? ''), username: String(c.username ?? ''), appPassword: '',
    timeoutMs: String(c.timeoutMs ?? 10000), pollingIntervalSec: String(c.pollingIntervalSec ?? 300),
  });
  const [test, setTest] = useState<Test>({ state: 'idle' });
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const vault = useVaultBindings(instance);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((cur) => ({ ...cur, [k]: v }));

  const timeout = Number(f.timeoutMs); const poll = Number(f.pollingIntervalSec);
  const errors = {
    instanceName: !f.instanceName.trim(),
    baseUrl: !validUrl(f.baseUrl),
    username: !vault.covers('username') && !f.username.trim(),
    appPassword: !vault.covers('appPassword') && !instance && !f.appPassword.trim(),
    timeoutMs: !Number.isFinite(timeout) || timeout < 1000 || timeout > 60000,
    pollingIntervalSec: !Number.isFinite(poll) || poll < 60 || poll > 3600,
  };
  const invalid = Object.values(errors).some(Boolean);
  const config = () => ({
    instanceName: f.instanceName.trim(), baseUrl: f.baseUrl.trim(), username: f.username.trim(), timeoutMs: timeout, pollingIntervalSec: poll,
    ...(f.appPassword.trim() ? { appPassword: f.appPassword.trim() } : {}),
  });

  const runTest = async () => {
    setTest({ state: 'running' });
    try {
      const r = await apiFetch<{ ok: boolean; user?: string; roles?: string[]; latencyMs?: number; error?: string }>(`/api/modules/${moduleId}/test-connection`, {
        method: 'POST', json: { instanceId: instance?.id, ...vault.testPayload(), baseUrl: f.baseUrl.trim(), username: f.username.trim() || undefined, timeoutMs: timeout, ...(f.appPassword ? { appPassword: f.appPassword.trim() } : {}) },
      });
      setTest(r.ok ? { state: 'ok', user: r.user ?? '', roles: (r.roles ?? []).join(', '), ms: r.latencyMs ?? 0 } : { state: 'fail', error: r.error ?? 'error' });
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

  const field = (k: 'instanceName' | 'baseUrl' | 'username' | 'timeoutMs' | 'pollingIntervalSec', type = 'text', hide = false) => hide ? null : (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      <input className={inputClass} type={type} value={f[k]} onChange={(e) => set(k, e.target.value)} aria-invalid={errors[k]} autoComplete="off" />
      {errors[k] && <span className="text-xs text-hud-danger">{k === 'baseUrl' ? t('settings.url') : k === 'timeoutMs' ? t('settings.range', { min: 1000, max: 60000 }) : k === 'pollingIntervalSec' ? t('settings.range', { min: 60, max: 3600 }) : t('settings.required')}</span>}
    </label>
  );

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3" data-testid="wp-settings">
      {field('instanceName')}{field('baseUrl', 'url')}<CredentialSourcePicker vault={vault} />
      {field('username', 'text', vault.covers('username'))}
      {!vault.covers('appPassword') && (
        <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.appPassword')}</span>
          <input className={inputClass} type="password" autoComplete="off" value={f.appPassword} placeholder={instance ? t('settings.secretUnchanged') : ''} onChange={(e) => set('appPassword', e.target.value)} aria-invalid={errors.appPassword} />
          <span className="text-xs text-hud-muted">{t('settings.passwordHelp')}</span>
          {errors.appPassword && <span className="text-xs text-hud-danger">{t('settings.required')}</span>}
        </label>)}
      {field('timeoutMs', 'number')}{field('pollingIntervalSec', 'number')}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" disabled={test.state === 'running' || errors.baseUrl} onClick={() => void runTest()}>{test.state === 'running' ? t('settings.testing') : t('settings.test')}</Button>
        <span role="status" className={`text-sm ${test.state === 'ok' ? 'text-hud-ok' : 'text-hud-danger'}`}>
          {test.state === 'ok' && t('settings.testOk', { user: test.user, roles: test.roles, ms: test.ms })}
          {test.state === 'fail' && t('settings.testFail', { reason: t(`errors.${test.error}`, { defaultValue: test.error }) })}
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
