// Formulaire d'instance personnalisé (autoGenerateFromSchema = false) : ajoute le test de connexion.
// Le jeton n'est jamais pré-rempli : un champ vide à l'édition conserve la valeur stockée.
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass, type SettingsProps, CredentialSourcePicker, useVaultBindings } from '@ologicos/sdk';

interface Form { instanceName: string; baseUrl: string; plexToken: string; ignoreSslErrors: boolean; pollingIntervalSec: string; transcodeAlertThreshold: string }
type Test = { state: 'idle' | 'running' } | { state: 'ok'; name: string; version: string; platform: string; pass: boolean | null } | { state: 'fail'; reason: string };
const validUrl = (v: string) => { try { const u = new URL(v.trim()); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password && !u.search && !u.hash; } catch { return false; } };

export default function Settings({ moduleId, instance, defaults, onClose }: SettingsProps) {
  const { t } = useTranslation('mod:plex');
  const c = instance?.config ?? defaults?.config ?? {};
  const [f, setF] = useState<Form>({
    instanceName: instance?.name ?? defaults?.name ?? '', baseUrl: String(c.baseUrl ?? ''), plexToken: '', ignoreSslErrors: c.ignoreSslErrors !== false,
    pollingIntervalSec: String(c.pollingIntervalSec ?? 15), transcodeAlertThreshold: String(c.transcodeAlertThreshold ?? 3),
  });
  const [test, setTest] = useState<Test>({ state: 'idle' });
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const vault = useVaultBindings(instance);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((cur) => ({ ...cur, [k]: v }));

  const poll = Number(f.pollingIntervalSec); const thr = Number(f.transcodeAlertThreshold);
  const errors = {
    instanceName: !f.instanceName.trim(), baseUrl: !validUrl(f.baseUrl),
    pollingIntervalSec: !Number.isFinite(poll) || poll < 5 || poll > 3600,
    transcodeAlertThreshold: !Number.isInteger(thr) || thr < 1 || thr > 100,
    plexToken: !vault.covers('plexToken') && !instance && !f.plexToken.trim(),
  };
  const invalid = Object.values(errors).some(Boolean);
  const config = () => ({
    instanceName: f.instanceName.trim(), baseUrl: f.baseUrl.trim(), ignoreSslErrors: f.ignoreSslErrors, pollingIntervalSec: poll, transcodeAlertThreshold: thr,
    ...(f.plexToken.trim() ? { plexToken: f.plexToken.trim() } : {}),
  });

  const runTest = async () => {
    setTest({ state: 'running' });
    try {
      const r = await apiFetch<{ ok: boolean; friendlyName?: string | null; version?: string | null; platform?: string | null; plexPass?: boolean | null; error?: string }>(`/api/modules/${moduleId}/test-connection`, {
        method: 'POST',
        json: { instanceId: instance?.id, ...vault.testPayload(), baseUrl: f.baseUrl.trim(), ignoreSslErrors: f.ignoreSslErrors, ...(f.plexToken.trim() ? { plexToken: f.plexToken.trim() } : {}) },
      });
      setTest(r.ok ? { state: 'ok', name: r.friendlyName ?? '—', version: r.version ?? '—', platform: r.platform ?? '—', pass: r.plexPass ?? null } : { state: 'fail', reason: t(`errors.${r.error}`, { defaultValue: r.error ?? t('errors.error') }) });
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

  const field = (k: 'instanceName' | 'baseUrl' | 'pollingIntervalSec' | 'transcodeAlertThreshold', type = 'text') => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      <input className={inputClass} type={type} value={f[k]} onChange={(e) => set(k, e.target.value)} aria-invalid={errors[k]} placeholder={k === 'baseUrl' ? 'http://192.168.10.60:32400' : undefined} />
      {errors[k] && <span className="text-xs text-hud-danger">{k === 'pollingIntervalSec' ? t('settings.range', { min: 5, max: 3600 }) : k === 'transcodeAlertThreshold' ? t('settings.range', { min: 1, max: 100 }) : k === 'baseUrl' ? t('settings.urlFormat') : t('settings.required')}</span>}
    </label>
  );

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3" data-testid="plex-settings">
      {field('instanceName')}<CredentialSourcePicker vault={vault} />{field('baseUrl')}
      {!vault.covers('plexToken') && (
      <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.plexToken')}</span>
        <input className={inputClass} type="password" autoComplete="off" value={f.plexToken} placeholder={instance ? t('settings.secretUnchanged') : ''} onChange={(e) => set('plexToken', e.target.value)} aria-invalid={errors.plexToken} />
        {errors.plexToken && <span className="text-xs text-hud-danger">{t('settings.required')}</span>}
      </label>
      )}
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.ignoreSslErrors} onChange={(e) => set('ignoreSslErrors', e.target.checked)} />{t('module.fields.ignoreSslErrors')}</label>
      {field('pollingIntervalSec', 'number')}{field('transcodeAlertThreshold', 'number')}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" disabled={errors.baseUrl || test.state === 'running' || (!instance && errors.plexToken)} onClick={() => void runTest()}>
          {test.state === 'running' ? t('settings.testing') : t('settings.test')}
        </Button>
        <span role="status" className={`text-sm ${test.state === 'ok' ? 'text-hud-ok' : 'text-hud-danger'}`}>
          {test.state === 'ok' && t('settings.testOk', { name: test.name, version: test.version, platform: test.platform, pass: test.pass === null ? '—' : t(test.pass ? 'settings.yes' : 'settings.no') })}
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
