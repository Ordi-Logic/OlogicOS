// Formulaire d'instance personnalisé (autoGenerateFromSchema = false) : test de connexion inclus.
// Le mot de passe n'est jamais pré-rempli : un champ vide à l'édition conserve la valeur stockée.
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass, type SettingsProps, CredentialSourcePicker, useVaultBindings } from '@ologicos/sdk';

const RANGES = { port: [1, 65535], pollingIntervalSec: [10, 3600], connectionsWarnPct: [1, 100], blockWarnSec: [1, 3600], cacheWarnPct: [1, 100] } as const;
type NumKey = keyof typeof RANGES;
interface Form {
  instanceName: string; host: string; defaultDatabase: string; username: string; password: string; sslEnabled: boolean; ignoreSslErrors: boolean; allowWriteQueries: boolean;
  port: string; pollingIntervalSec: string; connectionsWarnPct: string; blockWarnSec: string; cacheWarnPct: string;
}
interface Probe { engine: string; version: string | null; hostname: string | null; readOnly: boolean; uptimeSec: number | null; databases: string[]; ms: number }
type Test = { state: 'idle' | 'running' } | ({ state: 'ok' } & Probe) | { state: 'fail'; reason: string };
const HOST_RE = /^[A-Za-z0-9._:%\-[\]]{1,253}$/;

export default function Settings({ moduleId, instance, defaults, onClose }: SettingsProps) {
  const { t } = useTranslation('mod:mysql-manager');
  const c = instance?.config ?? defaults?.config ?? {};
  const [f, setF] = useState<Form>({
    instanceName: instance?.name ?? defaults?.name ?? '', host: String(c.host ?? ''), defaultDatabase: String(c.defaultDatabase ?? ''), username: String(c.username ?? ''), password: '',
    sslEnabled: c.sslEnabled === true, ignoreSslErrors: c.ignoreSslErrors !== false, allowWriteQueries: c.allowWriteQueries === true,
    port: String(c.port ?? 3306), pollingIntervalSec: String(c.pollingIntervalSec ?? 30), connectionsWarnPct: String(c.connectionsWarnPct ?? 80), blockWarnSec: String(c.blockWarnSec ?? 10), cacheWarnPct: String(c.cacheWarnPct ?? 90),
  });
  const [test, setTest] = useState<Test>({ state: 'idle' });
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const vault = useVaultBindings(instance);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => { setF((cur) => ({ ...cur, [k]: v })); setTest({ state: 'idle' }); };

  const bad = (k: NumKey) => { const n = Number(f[k]); return !Number.isFinite(n) || n < RANGES[k][0] || n > RANGES[k][1]; };
  const errors = {
    instanceName: !f.instanceName.trim(), host: !HOST_RE.test(f.host.trim()), defaultDatabase: f.defaultDatabase.length > 64 || /[`\\\u0000-\u001f]/.test(f.defaultDatabase), username: !vault.covers('username') && !f.username.trim(),
    password: !vault.covers('password') && !instance && !f.password, port: bad('port'), pollingIntervalSec: bad('pollingIntervalSec'), connectionsWarnPct: bad('connectionsWarnPct'), blockWarnSec: bad('blockWarnSec'), cacheWarnPct: bad('cacheWarnPct'),
  };
  const invalid = Object.values(errors).some(Boolean);
  const connInvalid = errors.host || errors.username || errors.port || errors.defaultDatabase || errors.password;

  const conn = () => ({
    host: f.host.trim(), port: Number(f.port), ...(f.defaultDatabase.trim() ? { defaultDatabase: f.defaultDatabase.trim() } : {}), username: f.username.trim(),
    sslEnabled: f.sslEnabled, ignoreSslErrors: f.ignoreSslErrors, ...(f.password ? { password: f.password } : {}),
  });
  const config = () => ({
    instanceName: f.instanceName.trim(), ...conn(), allowWriteQueries: f.allowWriteQueries,
    pollingIntervalSec: Number(f.pollingIntervalSec), connectionsWarnPct: Number(f.connectionsWarnPct), blockWarnSec: Number(f.blockWarnSec), cacheWarnPct: Number(f.cacheWarnPct),
  });

  const runTest = async () => {
    setTest({ state: 'running' });
    try {
      const r = await apiFetch<{ ok: boolean; error?: string } & Probe>(`/api/modules/${moduleId}/test-connection`, { method: 'POST', json: { instanceId: instance?.id, ...vault.testPayload(), ...conn() } });
      setTest(r.ok ? { state: 'ok', engine: r.engine, version: r.version, hostname: r.hostname, readOnly: r.readOnly, uptimeSec: r.uptimeSec, databases: r.databases ?? [], ms: r.ms } : { state: 'fail', reason: t(`errors.${r.error}`, { defaultValue: r.error ?? t('errors.error') }) });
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

  const text = (k: 'instanceName' | 'host' | 'defaultDatabase' | 'username') => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      <input className={inputClass} value={f[k]} autoComplete="off" spellCheck={false} onChange={(e) => set(k, e.target.value)} aria-invalid={errors[k]} />
      {errors[k] && <span className="text-xs text-hud-danger">{t(k === 'host' || k === 'defaultDatabase' ? 'settings.invalid' : 'settings.required')}</span>}
    </label>
  );
  const num = (k: NumKey) => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      <input className={inputClass} type="number" value={f[k]} onChange={(e) => set(k, e.target.value)} aria-invalid={errors[k]} />
      {errors[k] && <span className="text-xs text-hud-danger">{t('settings.range', { min: RANGES[k][0], max: RANGES[k][1] })}</span>}
    </label>
  );

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3" data-testid="my-settings">
      {text('instanceName')}<CredentialSourcePicker vault={vault} />{text('host')}{num('port')}{text('defaultDatabase')}{!vault.covers('username') && text('username')}
      {!vault.covers('password') && (
      <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.password')}</span>
        <input className={inputClass} type="password" autoComplete="new-password" spellCheck={false} value={f.password} placeholder={instance ? t('settings.secretUnchanged') : ''}
          onChange={(e) => set('password', e.target.value)} aria-invalid={errors.password} />
        {errors.password && <span className="text-xs text-hud-danger">{t('settings.required')}</span>}
      </label>
      )}
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.sslEnabled} onChange={(e) => set('sslEnabled', e.target.checked)} />{t('module.fields.sslEnabled')}</label>
      {f.sslEnabled && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.ignoreSslErrors} onChange={(e) => set('ignoreSslErrors', e.target.checked)} />{t('module.fields.ignoreSslErrors')}</label>}
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.allowWriteQueries} onChange={(e) => set('allowWriteQueries', e.target.checked)} />{t('module.fields.allowWriteQueries')}</label>
      {f.allowWriteQueries && <p className="text-xs text-hud-warn">{t('settings.writeWarning')}</p>}
      {num('pollingIntervalSec')}{num('connectionsWarnPct')}{num('blockWarnSec')}{num('cacheWarnPct')}
      <p className="text-xs text-hud-muted">{t('settings.privileges')}</p>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" data-testid="my-test" disabled={test.state === 'running' || connInvalid} onClick={() => void runTest()}>
          {test.state === 'running' ? t('settings.testing') : t('settings.test')}
        </Button>
        <span role="status" className={`text-sm ${test.state === 'ok' ? 'text-hud-ok' : 'text-hud-danger'}`} data-testid="my-test-result">
          {test.state === 'ok' && t('settings.testOk', { engine: test.engine, version: test.version ?? '—', count: test.databases.length, ms: test.ms })}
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
