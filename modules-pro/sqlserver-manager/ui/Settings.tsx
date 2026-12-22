// Formulaire d'instance personnalisé (autoGenerateFromSchema = false) : test de connexion inclus.
// Le mot de passe n'est jamais pré-rempli : un champ vide à l'édition conserve la valeur stockée.
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass, type SettingsProps, CredentialSourcePicker, useVaultBindings } from '@ologicos/sdk';

const RANGES = { port: [1, 65535], backupAlertThresholdHours: [1, 8760], pollingIntervalSec: [10, 3600], pleWarnSec: [1, 100000], blockWarnSec: [1, 3600] } as const;
type NumKey = keyof typeof RANGES;
interface Form {
  instanceName: string; host: string; sqlInstance: string; username: string; password: string;
  encrypt: boolean; trustServerCertificate: boolean; readOnlyMode: boolean; port: string; backupAlertThresholdHours: string; pollingIntervalSec: string; pleWarnSec: string; blockWarnSec: string;
}
interface Probe { version: string | null; edition: string | null; productVersion: string | null; ms: number }
type Test = { state: 'idle' | 'running' } | ({ state: 'ok' } & Probe) | { state: 'fail'; reason: string };
const HOST_RE = /^[A-Za-z0-9._:%\-[\]]{1,253}$/;
const INST_RE = /^[A-Za-z0-9_$#-]{1,64}$/;

export default function Settings({ moduleId, instance, defaults, onClose }: SettingsProps) {
  const { t } = useTranslation('mod:sqlserver-manager');
  const c = instance?.config ?? defaults?.config ?? {};
  const [f, setF] = useState<Form>({
    instanceName: instance?.name ?? defaults?.name ?? '', host: String(c.host ?? ''), sqlInstance: String(c.sqlInstance ?? ''), username: String(c.username ?? ''), password: '',
    encrypt: c.encrypt !== false, trustServerCertificate: c.trustServerCertificate !== false, readOnlyMode: c.readOnlyMode !== false,
    port: String(c.port ?? 1433), backupAlertThresholdHours: String(c.backupAlertThresholdHours ?? 24), pollingIntervalSec: String(c.pollingIntervalSec ?? 30),
    pleWarnSec: String(c.pleWarnSec ?? 300), blockWarnSec: String(c.blockWarnSec ?? 10),
  });
  const [test, setTest] = useState<Test>({ state: 'idle' });
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const vault = useVaultBindings(instance);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => { setF((cur) => ({ ...cur, [k]: v })); setTest({ state: 'idle' }); };

  const bad = (k: NumKey) => { const n = Number(f[k]); return !Number.isFinite(n) || n < RANGES[k][0] || n > RANGES[k][1]; };
  const errors = {
    instanceName: !f.instanceName.trim(),
    host: !HOST_RE.test(f.host.trim()),
    sqlInstance: f.sqlInstance.trim() !== '' && !INST_RE.test(f.sqlInstance.trim()),
    username: !vault.covers('username') && !f.username.trim(),
    password: !vault.covers('password') && !instance && !f.password,
    port: bad('port'), backupAlertThresholdHours: bad('backupAlertThresholdHours'), pollingIntervalSec: bad('pollingIntervalSec'), pleWarnSec: bad('pleWarnSec'), blockWarnSec: bad('blockWarnSec'),
  };
  const invalid = Object.values(errors).some(Boolean);
  const connInvalid = errors.host || errors.sqlInstance || errors.username || errors.port || errors.password;

  const conn = () => ({
    host: f.host.trim(), port: Number(f.port), ...(f.sqlInstance.trim() ? { sqlInstance: f.sqlInstance.trim() } : {}), username: f.username.trim(),
    encrypt: f.encrypt, trustServerCertificate: f.trustServerCertificate, ...(f.password ? { password: f.password } : {}),
  });
  const config = () => ({
    instanceName: f.instanceName.trim(), ...conn(), readOnlyMode: f.readOnlyMode,
    backupAlertThresholdHours: Number(f.backupAlertThresholdHours), pollingIntervalSec: Number(f.pollingIntervalSec), pleWarnSec: Number(f.pleWarnSec), blockWarnSec: Number(f.blockWarnSec),
  });

  const runTest = async () => {
    setTest({ state: 'running' });
    try {
      const r = await apiFetch<{ ok: boolean; error?: string } & Probe>(`/api/modules/${moduleId}/test-connection`, { method: 'POST', json: { instanceId: instance?.id, ...vault.testPayload(), ...conn() } });
      setTest(r.ok ? { state: 'ok', version: r.version, edition: r.edition, productVersion: r.productVersion, ms: r.ms } : { state: 'fail', reason: t(`errors.${r.error}`, { defaultValue: r.error ?? t('errors.error') }) });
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

  const text = (k: 'instanceName' | 'host' | 'sqlInstance' | 'username', opts: { required?: boolean; hint?: string } = {}) => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      <input className={inputClass} value={f[k]} autoComplete="off" spellCheck={false} onChange={(e) => set(k, e.target.value)} aria-invalid={errors[k]} />
      {errors[k] && <span className="text-xs text-hud-danger">{t(k === 'host' || k === 'sqlInstance' ? 'settings.invalid' : 'settings.required')}</span>}
      {opts.hint && <span className="text-xs text-hud-muted">{opts.hint}</span>}
    </label>
  );
  const num = (k: NumKey) => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      <input className={inputClass} type="number" value={f[k]} onChange={(e) => set(k, e.target.value)} aria-invalid={errors[k]} />
      {errors[k] && <span className="text-xs text-hud-danger">{t('settings.range', { min: RANGES[k][0], max: RANGES[k][1] })}</span>}
    </label>
  );
  const check = (k: 'encrypt' | 'trustServerCertificate' | 'readOnlyMode') => (
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f[k]} onChange={(e) => set(k, e.target.checked)} />{t(`module.fields.${k}`)}</label>
  );

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3" data-testid="mssql-settings">
      {text('instanceName')}<CredentialSourcePicker vault={vault} />{text('host')}{num('port')}{text('sqlInstance', { hint: t('settings.sqlInstanceHint') })}{!vault.covers('username') && text('username')}
      {!vault.covers('password') && (
      <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.password')}</span>
        <input className={inputClass} type="password" autoComplete="new-password" spellCheck={false} value={f.password} placeholder={instance ? t('settings.secretUnchanged') : ''}
          onChange={(e) => set('password', e.target.value)} aria-invalid={errors.password} />
        {errors.password && <span className="text-xs text-hud-danger">{t('settings.required')}</span>}
      </label>
      )}
      {check('encrypt')}{check('trustServerCertificate')}{check('readOnlyMode')}
      {!f.readOnlyMode && <p className="text-xs text-hud-warn">{t('settings.writeWarning')}</p>}
      {num('backupAlertThresholdHours')}{num('pollingIntervalSec')}{num('pleWarnSec')}{num('blockWarnSec')}
      <p className="text-xs text-hud-muted">{t('settings.privileges')}</p>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" data-testid="mssql-test" disabled={test.state === 'running' || connInvalid} onClick={() => void runTest()}>
          {test.state === 'running' ? t('settings.testing') : t('settings.test')}
        </Button>
        <span role="status" className={`text-sm ${test.state === 'ok' ? 'text-hud-ok' : 'text-hud-danger'}`} data-testid="mssql-test-result">
          {test.state === 'ok' && t('settings.testOk', { version: test.version ?? '—', edition: test.edition ?? '—', productVersion: test.productVersion ?? '—', ms: test.ms })}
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
