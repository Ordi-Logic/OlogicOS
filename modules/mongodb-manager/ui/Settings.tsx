// Formulaire d'instance personnalisé (autoGenerateFromSchema = false) : test de connexion inclus.
// L'URI stockée n'est jamais renvoyée : un champ vide à l'édition la conserve. À la création, une URI sans identifiants
// peut être proposée (scanner réseau) ; elle est alors affichée en clair pour pouvoir y ajouter utilisateur et options.
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass, type SettingsProps, CredentialSourcePicker, useVaultBindings } from '@ologicos/sdk';

interface Form {
  instanceName: string; connectionUri: string; tlsEnabled: boolean; allowInvalidCertificates: boolean; readOnlyMode: boolean;
  pollingIntervalSec: string; replLagWarnSec: string; connUsagePct: string; slowOpSec: string;
}
interface Probe { version: string | null; storageEngine: string | null; role: string | null; ms: number }
type Test = { state: 'idle' | 'running' } | ({ state: 'ok' } & Probe) | { state: 'fail'; reason: string };
const URI_RE = /^mongodb(\+srv)?:\/\/\S+$/;
const RANGES = { pollingIntervalSec: [10, 3600], replLagWarnSec: [1, 3600], connUsagePct: [50, 99], slowOpSec: [1, 600] } as const;
type NumKey = keyof typeof RANGES;

export default function Settings({ moduleId, instance, defaults, onClose }: SettingsProps) {
  const { t } = useTranslation('mod:mongodb-manager');
  const c = instance?.config ?? defaults?.config ?? {};
  const [f, setF] = useState<Form>({
    instanceName: instance?.name ?? defaults?.name ?? '', connectionUri: instance ? '' : String(defaults?.config?.connectionUri ?? ''), tlsEnabled: c.tlsEnabled === true, allowInvalidCertificates: c.allowInvalidCertificates === true,
    readOnlyMode: c.readOnlyMode !== false, pollingIntervalSec: String(c.pollingIntervalSec ?? 30), replLagWarnSec: String(c.replLagWarnSec ?? 10),
    connUsagePct: String(c.connUsagePct ?? 85), slowOpSec: String(c.slowOpSec ?? 2),
  });
  const [test, setTest] = useState<Test>({ state: 'idle' });
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const vault = useVaultBindings(instance);
  const [showUri, setShowUri] = useState(true); // l'URI est lisible par défaut (mot de passe masqué côté serveur)
  const [savedUri, setSavedUri] = useState<string | null>(null);
  useEffect(() => {
    if (!instance) return;
    let alive = true;
    apiFetch<{ uri: string }>(`/api/modules/${moduleId}/instances/${instance.id}/uri-preview`).then((r) => { if (alive) setSavedUri(r.uri || null); }, () => undefined);
    return () => { alive = false; };
  }, [instance, moduleId]);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((cur) => ({ ...cur, [k]: v }));

  const bad = (k: NumKey) => { const n = Number(f[k]); return !Number.isFinite(n) || n < RANGES[k][0] || n > RANGES[k][1]; };
  const errors = {
    instanceName: !f.instanceName.trim(),
    connectionUri: !vault.covers('connectionUri') && (f.connectionUri ? !URI_RE.test(f.connectionUri.trim()) : !instance),
    pollingIntervalSec: bad('pollingIntervalSec'), replLagWarnSec: bad('replLagWarnSec'), connUsagePct: bad('connUsagePct'), slowOpSec: bad('slowOpSec'),
  };
  const invalid = Object.values(errors).some(Boolean);

  const config = () => ({
    instanceName: f.instanceName.trim(), tlsEnabled: f.tlsEnabled, allowInvalidCertificates: f.allowInvalidCertificates, readOnlyMode: f.readOnlyMode,
    pollingIntervalSec: Number(f.pollingIntervalSec), replLagWarnSec: Number(f.replLagWarnSec), connUsagePct: Number(f.connUsagePct), slowOpSec: Number(f.slowOpSec),
    ...(f.connectionUri ? { connectionUri: f.connectionUri.trim() } : {}),
  });

  const runTest = async () => {
    setTest({ state: 'running' });
    try {
      const r = await apiFetch<{ ok: boolean; error?: string } & Probe>(`/api/modules/${moduleId}/test-connection`, {
        method: 'POST',
        json: { instanceId: instance?.id, ...vault.testPayload(), tlsEnabled: f.tlsEnabled, allowInvalidCertificates: f.allowInvalidCertificates, ...(f.connectionUri ? { connectionUri: f.connectionUri.trim() } : {}) },
      });
      setTest(r.ok ? { state: 'ok', version: r.version, storageEngine: r.storageEngine, role: r.role, ms: r.ms } : { state: 'fail', reason: t(`errors.${r.error}`, { defaultValue: r.error ?? t('errors.error') }) });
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

  const num = (k: NumKey) => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      <input className={inputClass} type="number" value={f[k]} onChange={(e) => set(k, e.target.value)} aria-invalid={errors[k]} />
      {errors[k] && <span className="text-xs text-hud-danger">{t('settings.range', { min: RANGES[k][0], max: RANGES[k][1] })}</span>}
    </label>
  );

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3" data-testid="mongo-settings">
      <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.instanceName')}</span>
        <input className={inputClass} value={f.instanceName} onChange={(e) => set('instanceName', e.target.value)} aria-invalid={errors.instanceName} />
        {errors.instanceName && <span className="text-xs text-hud-danger">{t('settings.required')}</span>}
      </label>
      <CredentialSourcePicker vault={vault} />
      {!vault.covers('connectionUri') && (
      <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.connectionUri')}</span>
        <input className={`${inputClass} font-mono`} type={showUri ? 'text' : 'password'} autoComplete="off" spellCheck={false} value={f.connectionUri} placeholder={instance ? (savedUri ?? t('settings.secretUnchanged')) : 'mongodb://user:pass@host:27017/?authSource=admin'}
          onChange={(e) => { set('connectionUri', e.target.value); setTest({ state: 'idle' }); }} aria-invalid={errors.connectionUri} />
        {errors.connectionUri && <span className="text-xs text-hud-danger">{f.connectionUri ? t('settings.uriInvalid') : t('settings.required')}</span>}
      </label>
      )}
      {!vault.covers('connectionUri') && instance && savedUri && (
        <p className="text-xs text-hud-muted">{t('settings.currentUri')} <code className="break-all font-mono text-hud-text" data-testid="mongo-current-uri">{savedUri}</code> — {t('settings.secretUnchanged')}</p>)}
      {!vault.covers('connectionUri') && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={showUri} onChange={(e) => setShowUri(e.target.checked)} />{t('settings.showUri')}</label>}
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.tlsEnabled} onChange={(e) => set('tlsEnabled', e.target.checked)} />{t('module.fields.tlsEnabled')}</label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.allowInvalidCertificates} onChange={(e) => set('allowInvalidCertificates', e.target.checked)} />{t('module.fields.allowInvalidCertificates')}</label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.readOnlyMode} onChange={(e) => set('readOnlyMode', e.target.checked)} />{t('module.fields.readOnlyMode')}</label>
      {!f.readOnlyMode && <p className="text-xs text-hud-warn">{t('settings.writeWarning')}</p>}
      {num('pollingIntervalSec')}{num('replLagWarnSec')}{num('connUsagePct')}{num('slowOpSec')}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" data-testid="mongo-test" disabled={test.state === 'running' || errors.connectionUri} onClick={() => void runTest()}>
          {test.state === 'running' ? t('settings.testing') : t('settings.test')}
        </Button>
        <span role="status" className={`text-sm ${test.state === 'ok' ? 'text-hud-ok' : 'text-hud-danger'}`} data-testid="mongo-test-result">
          {test.state === 'ok' && t('settings.testOk', { version: test.version ?? '—', engine: test.storageEngine ?? '—', role: test.role ? t(`role.${test.role}`, { defaultValue: test.role }) : '—', ms: test.ms })}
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
