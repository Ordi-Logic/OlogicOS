// Formulaire d'instance personnalisé (autoGenerateFromSchema = false) : liste de plages + test de plage côté serveur.
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass, type SettingsProps } from '@ologicos/sdk';

interface Form {
  instanceName: string; ipRanges: string; excludedIps: string; scanEngine: string; portProfile: string; customPorts: string;
  concurrency: string; timeoutMs: string; offlineAfterMisses: string; pollingIntervalSec: string;
  alertOnNewHost: boolean; alertOnNewPort: boolean; alertOnRiskyPort: boolean;
}
interface TestResult { ok: boolean; targets: number; excluded: number; ports: number; errors: { token: string; code: string }[]; nmap?: { available: boolean; version?: string | null } }
type Test = { state: 'idle' | 'running' } | { state: 'done'; r: TestResult } | { state: 'fail'; code: string };
const NUMS = { concurrency: [5, 250], timeoutMs: [100, 5000], offlineAfterMisses: [1, 10], pollingIntervalSec: [60, 86_400] } as const;
type NumKey = keyof typeof NUMS;

export default function Settings({ moduleId, instance, onClose }: SettingsProps) {
  const { t } = useTranslation('mod:network-scanner');
  const c = instance?.config ?? {};
  const s = (k: string, d: string) => String(c[k] ?? d);
  const [f, setF] = useState<Form>({
    instanceName: instance?.name ?? '', ipRanges: s('ipRanges', ''), excludedIps: s('excludedIps', ''), scanEngine: s('scanEngine', 'native-tcp'),
    portProfile: s('portProfile', 'quick-homelab'), customPorts: s('customPorts', ''), concurrency: s('concurrency', '50'), timeoutMs: s('timeoutMs', '800'),
    offlineAfterMisses: s('offlineAfterMisses', '2'), pollingIntervalSec: s('pollingIntervalSec', '900'),
    alertOnNewHost: c.alertOnNewHost !== false, alertOnNewPort: c.alertOnNewPort !== false, alertOnRiskyPort: c.alertOnRiskyPort !== false,
  });
  const [test, setTest] = useState<Test>({ state: 'idle' });
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => { setF((cur) => ({ ...cur, [k]: v })); setTest({ state: 'idle' }); };

  const bad = (k: NumKey) => { const n = Number(f[k]); return !Number.isInteger(n) || n < NUMS[k][0] || n > NUMS[k][1]; };
  const errors = { instanceName: !f.instanceName.trim(), ipRanges: !f.ipRanges.trim(), customPorts: f.portProfile === 'custom' && !f.customPorts.trim() };
  const invalid = Object.values(errors).some(Boolean) || (Object.keys(NUMS) as NumKey[]).some(bad);

  const config = () => ({
    instanceName: f.instanceName.trim(), ipRanges: f.ipRanges.trim(), excludedIps: f.excludedIps.trim(), scanEngine: f.scanEngine, portProfile: f.portProfile,
    customPorts: f.customPorts.trim(), concurrency: Number(f.concurrency), timeoutMs: Number(f.timeoutMs), offlineAfterMisses: Number(f.offlineAfterMisses),
    pollingIntervalSec: Number(f.pollingIntervalSec), alertOnNewHost: f.alertOnNewHost, alertOnNewPort: f.alertOnNewPort, alertOnRiskyPort: f.alertOnRiskyPort,
  });

  const runTest = async () => {
    setTest({ state: 'running' });
    try { setTest({ state: 'done', r: await apiFetch<TestResult>(`/api/modules/${moduleId}/test-connection`, { method: 'POST', json: { config: config() } }) }); }
    catch (e) { setTest({ state: 'fail', code: e instanceof ApiError ? e.message : 'error' }); }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (invalid) return;
    setSaving(true); setErr(null);
    try {
      const body = { name: f.instanceName.trim(), config: config() };
      if (instance) await apiFetch(`/api/instances/${instance.id}`, { method: 'PATCH', json: body });
      else await apiFetch('/api/instances', { method: 'POST', json: { moduleId, ...body } });
      onClose();
    } catch (x) { setErr(x instanceof ApiError ? x.message : t('settings.saveError')); setSaving(false); }
  };

  const text = (k: 'instanceName' | 'ipRanges' | 'excludedIps' | 'customPorts', hint?: string) => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      <input className={inputClass} value={f[k]} onChange={(e) => set(k, e.target.value)} aria-invalid={k in errors && errors[k as keyof typeof errors]} />
      {hint && <span className="text-xs text-hud-muted">{hint}</span>}
      {k in errors && errors[k as keyof typeof errors] && <span className="text-xs text-hud-danger">{t('settings.required')}</span>}
    </label>
  );
  const num = (k: NumKey) => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      <input className={inputClass} type="number" min={NUMS[k][0]} max={NUMS[k][1]} value={f[k]} onChange={(e) => set(k, e.target.value)} aria-invalid={bad(k)} />
      {bad(k) && <span className="text-xs text-hud-danger">{t('settings.range', { min: NUMS[k][0], max: NUMS[k][1] })}</span>}
    </label>
  );
  const check = (k: 'alertOnNewHost' | 'alertOnNewPort' | 'alertOnRiskyPort') => (
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f[k]} onChange={(e) => set(k, e.target.checked)} />{t(`module.fields.${k}`)}</label>
  );

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3" data-testid="netscan-settings">
      {text('instanceName')}{text('ipRanges', t('settings.rangesHint'))}{text('excludedIps')}
      <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.scanEngine')}</span>
        <select className={inputClass} value={f.scanEngine} onChange={(e) => set('scanEngine', e.target.value)}>
          {['native-tcp', 'nmap-cli'].map((k) => <option key={k} value={k}>{t(`settings.engines.${k}`)}</option>)}
        </select></label>
      <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.portProfile')}</span>
        <select className={inputClass} value={f.portProfile} onChange={(e) => set('portProfile', e.target.value)}>
          {['quick-homelab', 'top-100', 'full-1-1024', 'custom'].map((k) => <option key={k} value={k}>{t(`settings.profiles.${k}`)}</option>)}
        </select></label>
      {f.portProfile === 'custom' && text('customPorts', t('settings.portsHint'))}
      <div className="grid grid-cols-2 gap-3">{num('concurrency')}{num('timeoutMs')}{num('pollingIntervalSec')}{num('offlineAfterMisses')}</div>
      {check('alertOnNewHost')}{check('alertOnNewPort')}{check('alertOnRiskyPort')}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" disabled={!f.ipRanges.trim() || test.state === 'running'} onClick={() => void runTest()}>{test.state === 'running' ? t('settings.testing') : t('settings.test')}</Button>
        <div role="status" className="text-sm" data-testid="netscan-test">
          {test.state === 'done' && (test.r.ok
            ? <span className="text-hud-ok">{t('settings.testOk', { targets: test.r.targets, excluded: test.r.excluded, ports: test.r.ports })}{test.r.nmap?.available ? ` ${t('settings.nmapOk', { version: test.r.nmap.version ?? '?' })}` : ''}</span>
            : <ul className="text-hud-danger">{test.r.errors.map((x, i) => <li key={`${x.token}-${i}`}>{x.token ? <code>{x.token}</code> : null} {t(`errors.${x.code}`, { defaultValue: t('errors.error') })}</li>)}</ul>)}
          {test.state === 'fail' && <span className="text-hud-danger">{t(`errors.${test.code}`, { defaultValue: t('errors.error') })}</span>}
        </div>
      </div>
      {err && <p role="alert" className="text-sm text-hud-danger">{err}</p>}
      <div className="flex justify-end gap-2"><Button type="button" onClick={onClose}>{t('settings.cancel')}</Button><Button type="submit" variant="primary" disabled={invalid || saving}>{t('settings.save')}</Button></div>
    </form>
  );
}
