// Formulaire d'instance personnalisé : test de connexion Cloudflare. Le jeton n'est jamais pré-rempli :
// un champ vide à l'édition conserve la valeur stockée.
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass, type SettingsProps, CredentialSourcePicker, useVaultBindings } from '@ologicos/sdk';

interface Form { instanceName: string; apiToken: string; accountId: string; pollingIntervalSec: string; ddnsEnabled: boolean; ddnsRecords: string; ddnsIpv6: boolean }
type Test = { state: 'idle' | 'running' } | { state: 'ok'; zones: number; names: string[] } | { state: 'fail'; error: string };

export default function Settings({ moduleId, instance, onClose }: SettingsProps) {
  const { t } = useTranslation('mod:cloudflare');
  const c = instance?.config ?? {};
  const [f, setF] = useState<Form>({
    instanceName: instance?.name ?? '', apiToken: '', accountId: String(c.accountId ?? ''), pollingIntervalSec: String(c.pollingIntervalSec ?? 300),
    ddnsEnabled: c.ddnsEnabled === true, ddnsRecords: String(c.ddnsRecords ?? ''), ddnsIpv6: c.ddnsIpv6 === true,
  });
  const [test, setTest] = useState<Test>({ state: 'idle' });
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const vault = useVaultBindings(instance);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((cur) => ({ ...cur, [k]: v }));

  const poll = Number(f.pollingIntervalSec);
  const errors = {
    instanceName: !f.instanceName.trim(),
    apiToken: !vault.covers('apiToken') && !instance && !f.apiToken.trim(),
    accountId: !!f.accountId.trim() && !/^[0-9a-fA-F]{32}$/.test(f.accountId.trim()),
    pollingIntervalSec: !Number.isFinite(poll) || poll < 60 || poll > 3600,
    ddnsRecords: f.ddnsEnabled && !f.ddnsRecords.trim(),
  };
  const invalid = Object.values(errors).some(Boolean);
  const config = () => ({
    instanceName: f.instanceName.trim(), accountId: f.accountId.trim(), pollingIntervalSec: poll, ddnsEnabled: f.ddnsEnabled, ddnsRecords: f.ddnsRecords.trim(), ddnsIpv6: f.ddnsIpv6,
    ...(f.apiToken.trim() ? { apiToken: f.apiToken.trim() } : {}),
  });

  const runTest = async () => {
    setTest({ state: 'running' });
    try {
      const r = await apiFetch<{ ok: boolean; zoneCount?: number; zones?: string[]; error?: string }>(`/api/modules/${moduleId}/test-connection`, {
        method: 'POST', json: { instanceId: instance?.id, ...vault.testPayload(), accountId: f.accountId.trim() || undefined, ...(f.apiToken ? { apiToken: f.apiToken.trim() } : {}) },
      });
      setTest(r.ok ? { state: 'ok', zones: r.zoneCount ?? 0, names: r.zones ?? [] } : { state: 'fail', error: r.error ?? 'error' });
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

  const text = (k: 'instanceName' | 'accountId' | 'pollingIntervalSec', type = 'text') => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      <input className={inputClass} type={type} value={f[k]} onChange={(e) => set(k, e.target.value)} aria-invalid={errors[k]} />
      {k === 'accountId' && <span className="text-xs text-hud-muted">{t('settings.accountHelp')}</span>}
      {errors[k] && <span className="text-xs text-hud-danger">{k === 'pollingIntervalSec' ? t('settings.range', { min: 60, max: 3600 }) : k === 'accountId' ? t('settings.accountFormat') : t('settings.required')}</span>}
    </label>
  );

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3" data-testid="cf-settings">
      {text('instanceName')}<CredentialSourcePicker vault={vault} />
      {!vault.covers('apiToken') && (
        <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.apiToken')}</span>
          <input className={inputClass} type="password" autoComplete="off" value={f.apiToken} placeholder={instance ? t('settings.secretUnchanged') : ''} onChange={(e) => set('apiToken', e.target.value)} aria-invalid={errors.apiToken} />
          <span className="text-xs text-hud-muted">{t('settings.tokenHelp')}</span>
          {errors.apiToken && <span className="text-xs text-hud-danger">{t('settings.required')}</span>}
        </label>)}
      {text('accountId')}{text('pollingIntervalSec', 'number')}
      <fieldset className="flex flex-col gap-2 rounded border border-hud-border p-2">
        <legend className="hud-label px-1">{t('settings.ddns')}</legend>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.ddnsEnabled} onChange={(e) => set('ddnsEnabled', e.target.checked)} />{t('module.fields.ddnsEnabled')}</label>
        {f.ddnsEnabled && (
          <>
            <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.ddnsRecords')}</span>
              <textarea className={inputClass} rows={3} value={f.ddnsRecords} onChange={(e) => set('ddnsRecords', e.target.value)} placeholder="home.example.com, vpn.example.com" aria-invalid={errors.ddnsRecords} />
              <span className="text-xs text-hud-muted">{t('settings.ddnsHelp')}</span>
              {errors.ddnsRecords && <span className="text-xs text-hud-danger">{t('settings.required')}</span>}
            </label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.ddnsIpv6} onChange={(e) => set('ddnsIpv6', e.target.checked)} />{t('module.fields.ddnsIpv6')}</label>
          </>)}
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" disabled={test.state === 'running' || (!vault.covers('apiToken') && !instance && !f.apiToken)} onClick={() => void runTest()}>{test.state === 'running' ? t('settings.testing') : t('settings.test')}</Button>
        <span role="status" className={`text-sm ${test.state === 'ok' ? 'text-hud-ok' : 'text-hud-danger'}`}>
          {test.state === 'ok' && t('settings.testOk', { count: test.zones, names: test.names.join(', ') })}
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
