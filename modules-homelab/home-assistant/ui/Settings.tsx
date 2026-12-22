// Formulaire d'instance personnalisé (autoGenerateFromSchema = false) : test de connexion et aide au filtrage.
// Le jeton n'est jamais pré-rempli : un champ vide à l'édition conserve la valeur stockée.
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass, type SettingsProps, CredentialSourcePicker, useVaultBindings } from '@ologicos/sdk';

const DEFAULT_DOMAINS = 'sensor,binary_sensor,switch,climate,light,cover,scene,script,camera';
interface Form { instanceName: string; baseUrl: string; accessToken: string; ignoreSslErrors: boolean; allowedDomains: string; entityFilterPattern: string; maxEntities: string }
type Test = { state: 'idle' | 'running' } | { state: 'ok'; version: string; location: string; timeZone: string; count: number | null } | { state: 'fail'; reason: string };
const validUrl = (v: string) => { try { const u = new URL(v.trim()); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password && !u.search && !u.hash; } catch { return false; } };
const validDomains = (v: string) => /^[a-z][a-z0-9_]{0,40}(\s*,\s*[a-z][a-z0-9_]{0,40}){0,40}$/.test(v.trim());
const validPattern = (v: string) => { const parts = v.split(',').map((s) => s.trim()).filter(Boolean); return parts.length <= 20 && parts.every((p) => p.length <= 100); };

export default function Settings({ moduleId, instance, defaults, onClose }: SettingsProps) {
  const { t } = useTranslation('mod:home-assistant');
  const c = instance?.config ?? defaults?.config ?? {};
  const [f, setF] = useState<Form>({
    instanceName: instance?.name ?? defaults?.name ?? '', baseUrl: String(c.baseUrl ?? ''), accessToken: '', ignoreSslErrors: c.ignoreSslErrors !== false,
    allowedDomains: String(c.allowedDomains ?? DEFAULT_DOMAINS), entityFilterPattern: String(c.entityFilterPattern ?? ''), maxEntities: String(c.maxEntities ?? 2000),
  });
  const [test, setTest] = useState<Test>({ state: 'idle' });
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const vault = useVaultBindings(instance);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((cur) => ({ ...cur, [k]: v }));

  const max = Number(f.maxEntities);
  const errors = {
    instanceName: !f.instanceName.trim(), baseUrl: !validUrl(f.baseUrl), accessToken: !vault.covers('accessToken') && !instance && !f.accessToken.trim(),
    allowedDomains: !validDomains(f.allowedDomains), entityFilterPattern: !validPattern(f.entityFilterPattern),
    maxEntities: !Number.isInteger(max) || max < 50 || max > 10000,
  };
  const invalid = Object.values(errors).some(Boolean);
  const config = () => ({
    instanceName: f.instanceName.trim(), baseUrl: f.baseUrl.trim(), ignoreSslErrors: f.ignoreSslErrors,
    allowedDomains: f.allowedDomains.split(',').map((s) => s.trim()).filter(Boolean).join(','), entityFilterPattern: f.entityFilterPattern.trim(), maxEntities: max,
    ...(f.accessToken.trim() ? { accessToken: f.accessToken.trim() } : {}),
  });

  const runTest = async () => {
    setTest({ state: 'running' });
    try {
      const r = await apiFetch<{ ok: boolean; version?: string | null; locationName?: string | null; timeZone?: string | null; entityCount?: number | null; error?: string }>(`/api/modules/${moduleId}/test-connection`, {
        method: 'POST',
        json: { instanceId: instance?.id, ...vault.testPayload(), baseUrl: f.baseUrl.trim(), ignoreSslErrors: f.ignoreSslErrors, ...(f.accessToken.trim() ? { accessToken: f.accessToken.trim() } : {}) },
      });
      setTest(r.ok
        ? { state: 'ok', version: r.version ?? '—', location: r.locationName ?? '—', timeZone: r.timeZone ?? '—', count: r.entityCount ?? null }
        : { state: 'fail', reason: t(`errors.${r.error}`, { defaultValue: t('errors.error') }) });
    } catch (e) { setTest({ state: 'fail', reason: e instanceof ApiError ? t(`errors.${e.message}`, { defaultValue: t('errors.error') }) : t('errors.error') }); }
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

  const text = (k: 'instanceName' | 'baseUrl' | 'allowedDomains' | 'entityFilterPattern' | 'maxEntities', help?: string, type = 'text') => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      <input className={inputClass} type={type} value={f[k]} onChange={(e) => set(k, e.target.value)} aria-invalid={errors[k]} aria-describedby={help ? `ha-help-${k}` : undefined}
        placeholder={k === 'baseUrl' ? 'http://192.168.10.80:8123' : k === 'entityFilterPattern' ? '*rack*,*serveur*,*bureau*' : undefined} />
      {help && <span id={`ha-help-${k}`} className="text-xs text-hud-muted">{help}</span>}
      {errors[k] && <span className="text-xs text-hud-danger">{t('settings.required')}</span>}
    </label>
  );

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3" data-testid="ha-settings">
      {text('instanceName')}<CredentialSourcePicker vault={vault} />{text('baseUrl')}
      {!vault.covers('accessToken') && (
      <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.accessToken')}</span>
        <input className={inputClass} type="password" autoComplete="off" value={f.accessToken} placeholder={instance ? t('settings.tokenKeep') : ''} onChange={(e) => set('accessToken', e.target.value)} aria-invalid={errors.accessToken} aria-describedby="ha-help-token" />
        <span id="ha-help-token" className="text-xs text-hud-muted">{t('settings.tokenHelp')}</span>
        {errors.accessToken && <span className="text-xs text-hud-danger">{t('settings.required')}</span>}
      </label>
      )}
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.ignoreSslErrors} onChange={(e) => set('ignoreSslErrors', e.target.checked)} />{t('module.fields.ignoreSslErrors')}</label>
      <p className="-mt-2 text-xs text-hud-muted">{t('settings.sslHelp')}</p>
      {text('allowedDomains', t('settings.domainsHelp'))}
      {text('entityFilterPattern', t('settings.patternHelp'))}
      {text('maxEntities', t('settings.maxHelp'), 'number')}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" disabled={errors.baseUrl || test.state === 'running' || (!instance && errors.accessToken)} onClick={() => void runTest()}>
          {test.state === 'running' ? t('settings.testing') : t('settings.test')}
        </Button>
        <span role="status" className={`text-sm ${test.state === 'ok' ? 'text-hud-ok' : 'text-hud-danger'}`}>
          {test.state === 'ok' && <>{t('settings.testOk', { version: test.version, location: test.location, timeZone: test.timeZone })}{test.count !== null && ` — ${t('settings.testEntities', { count: test.count })}`}</>}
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
