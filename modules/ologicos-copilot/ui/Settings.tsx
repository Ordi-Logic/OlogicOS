// Formulaire d'instance personnalisé : profil LLM + test de connexion (modèle présent, tool-calling opérationnel).
// Secrets jamais pré-remplis : une clé vide à l'édition conserve la valeur stockée.
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass, type SettingsProps } from '@ologicos/sdk';
import { BASE } from './api';

type Provider = 'ollama' | 'openai-compatible' | 'anthropic';
interface Form {
  instanceName: string; providerType: Provider; baseUrl: string; apiKey: string; modelName: string; temperature: string; maxToolIterations: string;
  requireApprovalForDangerousTools: boolean; systemPromptOverride: string; ignoreSslErrors: boolean;
}
interface TestResult { ok: boolean; reachable: boolean; modelFound: boolean | null; toolCalling: boolean | null; latencyMs: number | null; code: string | null; models: string[]; warnings: string[] }
const validUrl = (v: string) => { try { const u = new URL(v.trim()); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password; } catch { return false; } };
const PLACEHOLDER: Record<Provider, string> = { ollama: 'http://192.168.10.50:11434', 'openai-compatible': 'https://api.openai.com/v1', anthropic: 'https://api.anthropic.com' };

export default function Settings({ moduleId, instance, onClose }: SettingsProps) {
  const { t } = useTranslation('mod:ologicos-copilot');
  const c = instance?.config ?? {};
  const [f, setF] = useState<Form>({
    instanceName: instance?.name ?? '', providerType: (c.providerType as Provider) ?? 'ollama', baseUrl: String(c.baseUrl ?? ''), apiKey: '', modelName: String(c.modelName ?? ''),
    temperature: String(c.temperature ?? 0.2), maxToolIterations: String(c.maxToolIterations ?? 8), requireApprovalForDangerousTools: c.requireApprovalForDangerousTools !== false,
    systemPromptOverride: String(c.systemPromptOverride ?? ''), ignoreSslErrors: c.ignoreSslErrors === true,
  });
  const [test, setTest] = useState<{ state: 'idle' | 'running' } | { state: 'done'; r: TestResult } | { state: 'fail'; reason: string }>({ state: 'idle' });
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((cur) => ({ ...cur, [k]: v }));

  const temp = Number(f.temperature); const iters = Number(f.maxToolIterations);
  const errors = {
    instanceName: !f.instanceName.trim(), baseUrl: !validUrl(f.baseUrl), modelName: !f.modelName.trim(),
    temperature: !Number.isFinite(temp) || temp < 0 || temp > 1, maxToolIterations: !Number.isInteger(iters) || iters < 1 || iters > 20,
  };
  const invalid = Object.values(errors).some(Boolean);
  const config = () => ({
    instanceName: f.instanceName.trim(), providerType: f.providerType, baseUrl: f.baseUrl.trim(), modelName: f.modelName.trim(), temperature: temp, maxToolIterations: iters,
    requireApprovalForDangerousTools: f.requireApprovalForDangerousTools, systemPromptOverride: f.systemPromptOverride, ignoreSslErrors: f.ignoreSslErrors,
    ...(f.apiKey ? { apiKey: f.apiKey } : {}),
  });

  const runTest = async () => {
    setTest({ state: 'running' });
    try {
      const r = await apiFetch<TestResult>(`/api/modules/${moduleId}/test-connection`, { method: 'POST', json: { instanceId: instance?.id, config: config() } });
      setTest({ state: 'done', r });
    } catch (e) { setTest({ state: 'fail', reason: e instanceof ApiError ? e.message : t('errors.error') }); }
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

  const text = (k: 'instanceName' | 'baseUrl' | 'modelName' | 'temperature' | 'maxToolIterations', type = 'text', msg?: string) => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(`module.fields.${k}`)}</span>
      <input className={inputClass} type={type} step={k === 'temperature' ? 0.1 : undefined} value={f[k]} onChange={(e) => set(k, e.target.value)} aria-invalid={errors[k]} placeholder={k === 'baseUrl' ? PLACEHOLDER[f.providerType] : undefined} />
      {errors[k] && <span className="text-xs text-hud-danger">{msg ?? t('settings.required')}</span>}
    </label>
  );
  const r = test.state === 'done' ? test.r : null;
  const mark = (v: boolean | null) => (v === null ? '—' : v ? t('settings.yes') : t('settings.no'));

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3" data-testid="copilot-settings">
      {text('instanceName')}
      <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.providerType')}</span>
        <select className={inputClass} value={f.providerType} onChange={(e) => set('providerType', e.target.value as Provider)}>
          {(['ollama', 'openai-compatible', 'anthropic'] as const).map((p) => <option key={p} value={p}>{t(`settings.providers.${p}`)}</option>)}
        </select></label>
      {text('baseUrl', 'text', t('settings.urlFormat'))}
      <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.apiKey')}</span>
        <input className={inputClass} type="password" autoComplete="off" value={f.apiKey} placeholder={instance ? t('settings.secretUnchanged') : t('settings.optional')} onChange={(e) => set('apiKey', e.target.value)} /></label>
      {text('modelName')}
      <div className="grid grid-cols-2 gap-3">{text('temperature', 'number', t('settings.range', { min: 0, max: 1 }))}{text('maxToolIterations', 'number', t('settings.range', { min: 1, max: 20 }))}</div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.requireApprovalForDangerousTools} onChange={(e) => set('requireApprovalForDangerousTools', e.target.checked)} />{t('module.fields.requireApprovalForDangerousTools')}</label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.ignoreSslErrors} onChange={(e) => set('ignoreSslErrors', e.target.checked)} />{t('module.fields.ignoreSslErrors')}</label>
      <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('module.fields.systemPromptOverride')}</span>
        <textarea className={inputClass} rows={3} maxLength={4000} value={f.systemPromptOverride} onChange={(e) => set('systemPromptOverride', e.target.value)} /></label>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" disabled={errors.baseUrl || errors.modelName || test.state === 'running'} onClick={() => void runTest()}>{test.state === 'running' ? t('settings.testing') : t('settings.test')}</Button>
        <div role="status" className="text-sm" data-testid="llm-test-result">
          {r && (
            <ul className={r.ok ? 'text-hud-ok' : 'text-hud-danger'}>
              <li>{t('settings.testReachable')} : {mark(r.reachable)}</li>
              <li>{t('settings.testModel')} : {mark(r.modelFound)}</li>
              <li>{t('settings.testTools')} : {mark(r.toolCalling)}</li>
              {r.code && <li>{t(`errors.${r.code}`, { defaultValue: r.code })}</li>}
              {r.warnings.includes('cleartext_api_key') && <li className="text-hud-warn">{t('settings.cleartextKey')}</li>}
            </ul>
          )}
          {test.state === 'fail' && <span className="text-hud-danger">{t('settings.testFail', { reason: test.reason })}</span>}
        </div>
      </div>
      {err && <p role="alert" className="text-sm text-hud-danger">{err}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onClose}>{t('cancel')}</Button>
        <Button type="submit" variant="primary" disabled={invalid || saving}>{t('save')}</Button>
      </div>
    </form>
  );
}
