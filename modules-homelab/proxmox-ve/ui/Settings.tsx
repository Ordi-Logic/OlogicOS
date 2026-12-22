// Formulaire d'instance personnalisé (autoGenerateFromSchema = false) : ajoute le test de connexion.
// Secrets jamais pré-remplis : un champ vide à l'édition conserve la valeur stockée.
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass, type SettingsProps, CredentialSourcePicker, useVaultBindings } from '@ologicos/sdk';

interface Form { instanceName: string; host: string; port: string; apiTokenId: string; apiTokenSecret: string; ignoreSslErrors: boolean; pollingIntervalSec: string; usageWarnPct: string; sshUsername: string; sshPort: string; sshPassword: string; sshPrivateKey: string; sshRemove: boolean }
type Test = { state: 'idle' | 'running' } | { state: 'ok'; version: string | null; nodes: number; guests: number } | { state: 'fail'; reason: string };
const TOKEN_ID = /^[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9._-]{1,64}![A-Za-z0-9._-]{1,64}$/;

export default function Settings({ moduleId, instance, defaults, onClose }: SettingsProps) {
  const { t } = useTranslation('mod:proxmox-ve');
  const c = instance?.config ?? defaults?.config ?? {};
  const [f, setF] = useState<Form>({
    instanceName: instance?.name ?? defaults?.name ?? '', host: String(c.host ?? ''), port: String(c.port ?? 8006), apiTokenId: String(c.apiTokenId ?? ''), apiTokenSecret: '',
    ignoreSslErrors: c.ignoreSslErrors !== false, pollingIntervalSec: String(c.pollingIntervalSec ?? 15), usageWarnPct: String(c.usageWarnPct ?? 85),
    sshUsername: String(c.sshUsername ?? 'root'), sshPort: String(c.sshPort ?? 22), sshPassword: '', sshPrivateKey: '', sshRemove: false,
  });
  const [test, setTest] = useState<Test>({ state: 'idle' });
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const vault = useVaultBindings(instance);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((cur) => ({ ...cur, [k]: v }));

  const port = Number(f.port); const sshPort = Number(f.sshPort);
  const hasSsh = !!(c.sshPassword || c.sshPrivateKey); const poll = Number(f.pollingIntervalSec); const warn = Number(f.usageWarnPct);
  const errors = {
    instanceName: !f.instanceName.trim(), host: !f.host.trim(), apiTokenId: !TOKEN_ID.test(f.apiTokenId.trim()),
    port: !Number.isInteger(port) || port < 1 || port > 65535,
    pollingIntervalSec: !Number.isFinite(poll) || poll < 5 || poll > 3600,
    usageWarnPct: !Number.isFinite(warn) || warn < 50 || warn > 99,
    apiTokenSecret: !vault.covers('apiTokenSecret') && !instance && !f.apiTokenSecret,
    sshPort: !Number.isInteger(sshPort) || sshPort < 1 || sshPort > 65535,
  };
  const invalid = Object.values(errors).some(Boolean);

  const config = () => ({
    instanceName: f.instanceName.trim(), host: f.host.trim(), port, apiTokenId: f.apiTokenId.trim(), ignoreSslErrors: f.ignoreSslErrors, pollingIntervalSec: poll, usageWarnPct: warn,
    ...(f.apiTokenSecret ? { apiTokenSecret: f.apiTokenSecret } : {}),
    sshUsername: f.sshUsername.trim() || 'root', sshPort,
    ...(f.sshRemove ? { sshPassword: null, sshPrivateKey: null } : { ...(f.sshPassword ? { sshPassword: f.sshPassword } : {}), ...(f.sshPrivateKey ? { sshPrivateKey: f.sshPrivateKey } : {}) }),
  });

  const runTest = async () => {
    setTest({ state: 'running' });
    try {
      const r = await apiFetch<{ ok: boolean; version?: string | null; nodes?: number; guests?: number; error?: string }>(`/api/modules/${moduleId}/test-connection`, {
        method: 'POST',
        json: { instanceId: instance?.id, ...vault.testPayload(), host: f.host.trim(), port, apiTokenId: f.apiTokenId.trim(), ignoreSslErrors: f.ignoreSslErrors, ...(f.apiTokenSecret ? { apiTokenSecret: f.apiTokenSecret } : {}) },
      });
      setTest(r.ok ? { state: 'ok', version: r.version ?? null, nodes: r.nodes ?? 0, guests: r.guests ?? 0 } : { state: 'fail', reason: t(`errors.${r.error}`, { defaultValue: r.error ?? t('errors.error') }) });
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

  const field = (k: 'instanceName' | 'host' | 'port' | 'apiTokenId' | 'pollingIntervalSec' | 'usageWarnPct' | 'sshPort', type = 'text') => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      <input className={inputClass} type={type} value={f[k]} onChange={(e) => set(k, e.target.value)} aria-invalid={errors[k]} placeholder={k === 'apiTokenId' ? 'root@pam!ologicos' : undefined} />
      {errors[k] && <span className="text-xs text-hud-danger">{k === 'port' || k === 'sshPort' ? t('settings.range', { min: 1, max: 65535 }) : k === 'pollingIntervalSec' ? t('settings.range', { min: 5, max: 3600 }) : k === 'usageWarnPct' ? t('settings.range', { min: 50, max: 99 }) : k === 'apiTokenId' ? t('settings.tokenFormat') : t('settings.required')}</span>}
    </label>
  );

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3" data-testid="proxmox-settings">
      {field('instanceName')}<CredentialSourcePicker vault={vault} />{field('host')}{field('port', 'number')}{field('apiTokenId')}
      {!vault.covers('apiTokenSecret') && (
      <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.apiTokenSecret')}</span>
        <input className={inputClass} type="password" autoComplete="off" value={f.apiTokenSecret} placeholder={instance ? t('settings.secretUnchanged') : ''} onChange={(e) => set('apiTokenSecret', e.target.value)} aria-invalid={errors.apiTokenSecret} />
        {errors.apiTokenSecret && <span className="text-xs text-hud-danger">{t('settings.required')}</span>}
      </label>
      )}
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.ignoreSslErrors} onChange={(e) => set('ignoreSslErrors', e.target.checked)} />{t('module.fields.ignoreSslErrors')}</label>
      {field('pollingIntervalSec', 'number')}{field('usageWarnPct', 'number')}
      <fieldset className="flex flex-col gap-3 rounded-md border border-hud-border p-3">
        <legend className="hud-label px-1">{t('settings.ssh.title')}</legend>
        <p className="text-xs text-hud-muted">{t('settings.ssh.hint')}</p>
        {!vault.covers('sshUsername') && <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.sshUsername')}</span>
          <input className={inputClass} value={f.sshUsername} onChange={(e) => set('sshUsername', e.target.value)} />
        </label>}
        {field('sshPort', 'number')}
        {!vault.covers('sshPassword') && <>
        <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.sshPassword')}</span>
          <input className={inputClass} type="password" autoComplete="new-password" value={f.sshPassword} disabled={f.sshRemove} placeholder={hasSsh ? t('settings.secretUnchanged') : ''} onChange={(e) => set('sshPassword', e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.sshPrivateKey')}</span>
          <textarea className={`${inputClass} font-mono`} rows={4} autoComplete="off" spellCheck={false} value={f.sshPrivateKey} disabled={f.sshRemove} placeholder={hasSsh ? t('settings.secretUnchanged') : ''} onChange={(e) => set('sshPrivateKey', e.target.value)} />
        </label>
        {instance && hasSsh && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.sshRemove} onChange={(e) => set('sshRemove', e.target.checked)} />{t('settings.ssh.remove')}</label>}
        </>}
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" disabled={!f.host.trim() || errors.port || errors.apiTokenId || test.state === 'running' || (!instance && errors.apiTokenSecret)} onClick={() => void runTest()}>
          {test.state === 'running' ? t('settings.testing') : t('settings.test')}
        </Button>
        <span role="status" className={`text-sm ${test.state === 'ok' ? 'text-hud-ok' : 'text-hud-danger'}`}>
          {test.state === 'ok' && t('settings.testOk', { version: test.version ?? '—', nodes: test.nodes, guests: test.guests })}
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
