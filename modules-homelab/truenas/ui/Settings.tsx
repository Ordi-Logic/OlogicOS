// Formulaire d'instance personnalisé (autoGenerateFromSchema = false) : ajoute le test de connexion.
// La clé d'API n'est jamais pré-remplie : un champ vide à l'édition conserve la valeur stockée.
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass, type SettingsProps, CredentialSourcePicker, useVaultBindings } from '@ologicos/sdk';
import { fmtBytes, fmtUptime } from './useTruenas';

interface Form { instanceName: string; baseUrl: string; apiKey: string; ignoreSslErrors: boolean; pollingIntervalSec: string }
interface TestOk { ok: true; flavor: 'scale' | 'core'; version: string | null; hostname: string | null; cpuModel: string | null; ramTotal: number | null; uptimeSec: number | null; insecureTransport: boolean }
type Test = { state: 'idle' | 'running' } | ({ state: 'ok' } & Omit<TestOk, 'ok'>) | { state: 'fail'; reason: string };
const validUrl = (v: string) => { try { const u = new URL(v.trim()); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password && !u.search && !u.hash; } catch { return false; } };

export default function Settings({ moduleId, instance, defaults, onClose }: SettingsProps) {
  const { t, i18n } = useTranslation('mod:truenas');
  const c = instance?.config ?? defaults?.config ?? {};
  const [f, setF] = useState<Form>({
    instanceName: instance?.name ?? defaults?.name ?? '', baseUrl: String(c.baseUrl ?? ''), apiKey: '',
    ignoreSslErrors: c.ignoreSslErrors !== false, pollingIntervalSec: String(c.pollingIntervalSec ?? 30),
  });
  const [test, setTest] = useState<Test>({ state: 'idle' });
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const vault = useVaultBindings(instance);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((cur) => ({ ...cur, [k]: v }));

  const poll = Number(f.pollingIntervalSec);
  const errors = {
    instanceName: !f.instanceName.trim(), baseUrl: !validUrl(f.baseUrl),
    pollingIntervalSec: !Number.isFinite(poll) || poll < 10 || poll > 3600, apiKey: !vault.covers('apiKey') && !instance && !f.apiKey,
  };
  const invalid = Object.values(errors).some(Boolean);
  const http = /^http:/i.test(f.baseUrl.trim());

  const runTest = async () => {
    setTest({ state: 'running' });
    try {
      const r = await apiFetch<TestOk | { ok: false; error?: string }>(`/api/modules/${moduleId}/test-connection`, {
        method: 'POST', json: { instanceId: instance?.id, ...vault.testPayload(), baseUrl: f.baseUrl.trim(), ignoreSslErrors: f.ignoreSslErrors, ...(f.apiKey ? { apiKey: f.apiKey } : {}) },
      });
      setTest(r.ok ? { state: 'ok', flavor: r.flavor, version: r.version, hostname: r.hostname, cpuModel: r.cpuModel, ramTotal: r.ramTotal, uptimeSec: r.uptimeSec, insecureTransport: r.insecureTransport }
        : { state: 'fail', reason: t(`errors.${r.error}`, { defaultValue: r.error ?? t('errors.error') }) });
    } catch (e) { setTest({ state: 'fail', reason: e instanceof ApiError ? e.message : t('errors.error') }); }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (invalid || vault.incomplete) return;
    setSaving(true); setErr(null);
    try {
      const body = { name: f.instanceName.trim(), config: { instanceName: f.instanceName.trim(), baseUrl: f.baseUrl.trim(), ignoreSslErrors: f.ignoreSslErrors, pollingIntervalSec: poll, ...(f.apiKey ? { apiKey: f.apiKey } : {}) } };
      if (instance) await apiFetch(`/api/instances/${instance.id}`, { method: 'PATCH', json: { ...body, ...vault.payload() } });
      else await apiFetch('/api/instances', { method: 'POST', json: { moduleId, ...body, ...vault.payload() } });
      onClose();
    } catch (x) { setErr(x instanceof ApiError ? x.message : t('settings.saveError')); setSaving(false); }
  };

  const field = (k: 'instanceName' | 'baseUrl' | 'pollingIntervalSec', type = 'text') => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      <input className={inputClass} type={type} value={f[k]} onChange={(e) => set(k, e.target.value)} aria-invalid={errors[k]} />
      {errors[k] && <span className="text-xs text-hud-danger">{k === 'pollingIntervalSec' ? t('settings.range', { min: 10, max: 3600 }) : k === 'baseUrl' ? t('settings.urlFormat') : t('settings.required')}</span>}
    </label>
  );

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3" data-testid="truenas-settings">
      {field('instanceName')}<CredentialSourcePicker vault={vault} />{field('baseUrl')}
      {http && <p role="note" className="text-xs text-hud-warn">{t('settings.httpWarning')}</p>}
      {!vault.covers('apiKey') && (
      <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.apiKey')}</span>
        <input className={inputClass} type="password" autoComplete="off" value={f.apiKey} placeholder={instance ? t('settings.secretUnchanged') : ''} onChange={(e) => set('apiKey', e.target.value)} aria-invalid={errors.apiKey} />
        {errors.apiKey && <span className="text-xs text-hud-danger">{t('settings.required')}</span>}
      </label>
      )}
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.ignoreSslErrors} onChange={(e) => set('ignoreSslErrors', e.target.checked)} />{t('module.fields.ignoreSslErrors')}</label>
      {field('pollingIntervalSec', 'number')}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" disabled={errors.baseUrl || test.state === 'running' || (!instance && errors.apiKey)} onClick={() => void runTest()}>
          {test.state === 'running' ? t('settings.testing') : t('settings.test')}
        </Button>
        <span role="status" className={`text-sm ${test.state === 'ok' ? 'text-hud-ok' : 'text-hud-danger'}`}>
          {test.state === 'ok' && t('settings.testOk', { flavor: t(`flavor.${test.flavor}`), version: test.version ?? '—', hostname: test.hostname ?? '—', cpu: test.cpuModel ?? '—', ram: fmtBytes(test.ramTotal, i18n.language), uptime: fmtUptime(test.uptimeSec) })}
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
