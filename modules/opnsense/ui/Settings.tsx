// Formulaire d'instance personnalisé (autoGenerateFromSchema = false) : ajoute le test de connexion.
// Secrets jamais pré-remplis : un champ vide à l'édition conserve la valeur stockée.
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass, type SettingsProps, CredentialSourcePicker, useVaultBindings } from '@ologicos/sdk';

interface Form { instanceName: string; host: string; port: string; apiKey: string; apiSecret: string; ignoreSslErrors: boolean; pollingIntervalSec: string }
type Test = { state: 'idle' | 'running' } | { state: 'ok'; version: string | null } | { state: 'fail'; reason: string };

export default function Settings({ moduleId, instance, defaults, onClose }: SettingsProps) {
  const { t } = useTranslation('mod:opnsense');
  const c = instance?.config ?? defaults?.config ?? {};
  const [f, setF] = useState<Form>({
    instanceName: instance?.name ?? defaults?.name ?? '', host: String(c.host ?? ''), port: String(c.port ?? 443), apiKey: '', apiSecret: '',
    ignoreSslErrors: c.ignoreSslErrors !== false, pollingIntervalSec: String(c.pollingIntervalSec ?? 30),
  });
  const [test, setTest] = useState<Test>({ state: 'idle' });
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const vault = useVaultBindings(instance);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((cur) => ({ ...cur, [k]: v }));

  const port = Number(f.port); const poll = Number(f.pollingIntervalSec);
  const errors = {
    instanceName: !f.instanceName.trim(), host: !f.host.trim(),
    port: !Number.isInteger(port) || port < 1 || port > 65535, pollingIntervalSec: !Number.isFinite(poll) || poll < 10 || poll > 3600,
    apiKey: !vault.covers('apiKey') && !instance && !f.apiKey, apiSecret: !vault.covers('apiSecret') && !instance && !f.apiSecret,
  };
  const invalid = Object.values(errors).some(Boolean);

  const config = () => ({
    instanceName: f.instanceName.trim(), host: f.host.trim(), port, ignoreSslErrors: f.ignoreSslErrors, pollingIntervalSec: poll,
    ...(f.apiKey ? { apiKey: f.apiKey } : {}), ...(f.apiSecret ? { apiSecret: f.apiSecret } : {}),
  });

  const runTest = async () => {
    setTest({ state: 'running' });
    try {
      const r = await apiFetch<{ ok: boolean; version?: string | null; error?: string }>(`/api/modules/${moduleId}/test-connection`, {
        method: 'POST',
        json: { instanceId: instance?.id, ...vault.testPayload(), host: f.host.trim(), port, ignoreSslErrors: f.ignoreSslErrors, ...(f.apiKey ? { apiKey: f.apiKey } : {}), ...(f.apiSecret ? { apiSecret: f.apiSecret } : {}) },
      });
      setTest(r.ok ? { state: 'ok', version: r.version ?? null } : { state: 'fail', reason: t(`errors.${r.error}`, { defaultValue: r.error ?? t('errors.error') }) });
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

  const field = (k: 'instanceName' | 'host' | 'port' | 'pollingIntervalSec', type = 'text') => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      <input className={inputClass} type={type} value={f[k]} onChange={(e) => set(k, e.target.value)} aria-invalid={errors[k]} />
      {errors[k] && <span className="text-xs text-hud-danger">{k === 'port' ? t('settings.range', { min: 1, max: 65535 }) : k === 'pollingIntervalSec' ? t('settings.range', { min: 10, max: 3600 }) : t('settings.required')}</span>}
    </label>
  );
  const secret = (k: 'apiKey' | 'apiSecret') => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      <input className={inputClass} type="password" autoComplete="off" value={f[k]} placeholder={instance ? t('settings.secretUnchanged') : ''} onChange={(e) => set(k, e.target.value)} aria-invalid={errors[k]} />
      {errors[k] && <span className="text-xs text-hud-danger">{t('settings.required')}</span>}
    </label>
  );

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3" data-testid="opnsense-settings">
      {field('instanceName')}<CredentialSourcePicker vault={vault} />{field('host')}{field('port', 'number')}{!vault.covers('apiKey') && secret('apiKey')}{!vault.covers('apiSecret') && secret('apiSecret')}
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.ignoreSslErrors} onChange={(e) => set('ignoreSslErrors', e.target.checked)} />{t('module.fields.ignoreSslErrors')}</label>
      {field('pollingIntervalSec', 'number')}
      <div className="flex items-center gap-3">
        <Button type="button" disabled={!f.host.trim() || errors.port || test.state === 'running' || (!instance && (errors.apiKey || errors.apiSecret))} onClick={() => void runTest()}>
          {test.state === 'running' ? t('settings.testing') : t('settings.test')}
        </Button>
        <span role="status" className={`text-sm ${test.state === 'ok' ? 'text-hud-ok' : 'text-hud-danger'}`}>
          {test.state === 'ok' && (test.version ? t('settings.testOk', { version: test.version }) : t('settings.testOkNoVersion'))}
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
