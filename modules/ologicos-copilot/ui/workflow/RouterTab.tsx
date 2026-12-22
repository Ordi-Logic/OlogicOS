// Onglet « Routeur » de l'éditeur de workflow : réglages globaux du routeur d'intention (étape 1 du pipeline).
// La clé API n'est jamais renvoyée par le serveur : un champ vide conserve la valeur stockée.
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, Button, inputClass, useInstances } from '@ologicos/sdk';
import { api, MODULE_ID, type RouterConfig } from '../api';

type Provider = RouterConfig['intentProviderType'];
const PROVIDERS: Provider[] = ['ollama', 'openai-compatible', 'anthropic'];
const PLACEHOLDER: Record<Provider, string> = { ollama: 'http://192.168.10.50:11434', 'openai-compatible': 'https://api.openai.com/v1', anthropic: 'https://api.anthropic.com' };
const validUrl = (v: string) => { try { const u = new URL(v.trim()); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password; } catch { return false; } };

interface Form {
  routingEnabled: boolean; routingMinConfidence: string; intentSameAsMain: boolean; intentProviderType: Provider; intentBaseUrl: string; intentApiKey: string;
  intentModelName: string; intentTemperature: string; intentTimeoutSec: string; routerPrompt: string;
}
type TestState = { state: 'idle' | 'running' } | { state: 'done'; ok: boolean; reachable: boolean; modelFound: boolean | null; jsonOutput: boolean | null; code: string | null } | { state: 'fail'; reason: string };

const toForm = (c: RouterConfig): Form => ({
  routingEnabled: c.routingEnabled, routingMinConfidence: String(c.routingMinConfidence), intentSameAsMain: c.intentSameAsMain, intentProviderType: c.intentProviderType,
  intentBaseUrl: c.intentBaseUrl, intentApiKey: '', intentModelName: c.intentModelName, intentTemperature: String(c.intentTemperature), intentTimeoutSec: String(c.intentTimeoutSec),
  routerPrompt: c.routerPrompt,
});

export function RouterTab() {
  const { t } = useTranslation('mod:ologicos-copilot');
  const { data: instances = [] } = useInstances(MODULE_ID);
  const instanceId = (instances.find((i) => i.enabled) ?? instances[0])?.id;
  const [f, setF] = useState<Form | null>(null);
  const [hasKey, setHasKey] = useState(false);
  const [defaultPrompt, setDefaultPrompt] = useState('');
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [errCode, setErrCode] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [test, setTest] = useState<TestState>({ state: 'idle' });

  const load = useCallback(async () => {
    const r = await api.router(instanceId).catch(() => null);
    if (!r) { setState('error'); setErrCode('error'); return; }
    setF(toForm(r.config)); setHasKey(!!r.config.intentApiKey); setDefaultPrompt(r.defaultPrompt); setState('idle'); setErrCode(null); setConfirmReset(false);
  }, [instanceId]);
  useEffect(() => { void load(); }, [load]);

  if (!f) return <div className="p-4 text-sm text-hud-muted" data-testid="router-tab">{state === 'error' ? t('workflow.router.loadError') : t('workflow.router.loading')}</div>;
  const set = <K extends keyof Form>(k: K, v: Form[K]) => { setF((cur) => (cur ? { ...cur, [k]: v } : cur)); setState('idle'); setTest({ state: 'idle' }); };
  const separate = f.routingEnabled && !f.intentSameAsMain;
  const conf = Number(f.routingMinConfidence); const temp = Number(f.intentTemperature); const timeout = Number(f.intentTimeoutSec);
  const bad = {
    conf: !(conf >= 0 && conf <= 1), baseUrl: separate && !validUrl(f.intentBaseUrl), model: separate && !f.intentModelName.trim(),
    temp: separate && !(temp >= 0 && temp <= 0.1), timeout: !(Number.isInteger(timeout) && timeout >= 3 && timeout <= 120),
  };
  const invalid = Object.values(bad).some(Boolean);
  const body = (): Partial<RouterConfig> => ({
    routingEnabled: f.routingEnabled, routingMinConfidence: conf, intentSameAsMain: f.intentSameAsMain, intentProviderType: f.intentProviderType,
    intentBaseUrl: f.intentBaseUrl.trim(), intentModelName: f.intentModelName.trim(), intentTemperature: temp, intentTimeoutSec: timeout, routerPrompt: f.routerPrompt,
    ...(f.intentApiKey ? { intentApiKey: f.intentApiKey } : {}),
  });
  const save = async () => {
    setState('saving');
    try { await api.saveRouter(body()); await load(); setState('saved'); } catch (e) { setErrCode(e instanceof ApiError ? e.message : 'error'); setState('error'); }
  };
  const reset = async () => {
    if (!confirmReset) { setConfirmReset(true); return; }
    try { await api.resetRouter(); await load(); setState('saved'); } catch { setErrCode('error'); setState('error'); }
  };
  const runTest = async () => {
    if (!instanceId) return;
    setTest({ state: 'running' });
    try {
      const r = await api.testRouter(instanceId, body());
      setTest({ state: 'done', ok: r.ok, reachable: r.reachable, modelFound: r.modelFound, jsonOutput: r.jsonOutput ?? null, code: r.code });
    } catch (e) { setTest({ state: 'fail', reason: e instanceof ApiError ? e.message : t('errors.error') }); }
  };
  const mark = (v: boolean | null) => (v === null ? '—' : v ? t('settings.yes') : t('settings.no'));
  const label = (key: string, child: React.ReactNode, err?: string | false) => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(key)}</span>{child}{err && <span className="text-xs text-hud-danger">{err}</span>}</label>
  );

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 overflow-y-auto p-4" data-testid="router-tab">
      <p className="text-xs text-hud-muted">{t('workflow.router.help')}</p>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.routingEnabled} onChange={(e) => set('routingEnabled', e.target.checked)} />{t('workflow.router.enabled')}</label>
      <div className="grid grid-cols-2 gap-3">
        {label('workflow.router.minConfidence', <input className={inputClass} type="number" step={0.05} min={0} max={1} value={f.routingMinConfidence} aria-invalid={bad.conf} onChange={(e) => set('routingMinConfidence', e.target.value)} />, bad.conf && t('settings.range', { min: 0, max: 1 }))}
        {label('workflow.router.timeout', <input className={inputClass} type="number" value={f.intentTimeoutSec} aria-invalid={bad.timeout} onChange={(e) => set('intentTimeoutSec', e.target.value)} />, bad.timeout && t('settings.range', { min: 3, max: 120 }))}
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.intentSameAsMain} onChange={(e) => set('intentSameAsMain', e.target.checked)} />{t('workflow.router.sameAsMain')}</label>
      {!f.intentSameAsMain && (
        <fieldset className="grid gap-3 rounded-md border border-hud-border p-3">
          <legend className="hud-label px-1">{t('workflow.router.model')}</legend>
          {label('workflow.router.provider', <select className={inputClass} value={f.intentProviderType} onChange={(e) => set('intentProviderType', e.target.value as Provider)}>{PROVIDERS.map((p) => <option key={p} value={p}>{t(`settings.providers.${p}`)}</option>)}</select>)}
          {label('workflow.router.baseUrl', <input className={inputClass} value={f.intentBaseUrl} aria-invalid={bad.baseUrl} placeholder={PLACEHOLDER[f.intentProviderType]} onChange={(e) => set('intentBaseUrl', e.target.value)} />, bad.baseUrl && t('settings.urlFormat'))}
          {label('workflow.router.apiKey', <input className={inputClass} type="password" autoComplete="off" value={f.intentApiKey} placeholder={hasKey ? t('settings.secretUnchanged') : t('settings.optional')} onChange={(e) => set('intentApiKey', e.target.value)} />)}
          {label('workflow.router.modelName', <input className={inputClass} value={f.intentModelName} aria-invalid={bad.model} onChange={(e) => set('intentModelName', e.target.value)} />, bad.model && t('settings.required'))}
          {label('workflow.router.temperature', <input className={inputClass} type="number" step={0.05} value={f.intentTemperature} aria-invalid={bad.temp} onChange={(e) => set('intentTemperature', e.target.value)} />, bad.temp && t('settings.range', { min: 0, max: 0.1 }))}
        </fieldset>
      )}
      <div className="flex flex-col gap-1 text-sm">
        <div className="flex items-center justify-between"><span className="hud-label">{t('workflow.router.prompt')}</span>
          <Button type="button" onClick={() => set('routerPrompt', '')} disabled={!f.routerPrompt}>{t('workflow.router.promptDefault')}</Button></div>
        <textarea className={inputClass} rows={5} maxLength={2000} value={f.routerPrompt} placeholder={defaultPrompt} aria-label={t('workflow.router.prompt')} onChange={(e) => set('routerPrompt', e.target.value)} />
        <span className="text-xs text-hud-muted">{t('workflow.router.promptHelp')}</span>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="primary" disabled={invalid || state === 'saving'} onClick={() => void save()}>{t('workflow.router.save')}</Button>
        <Button type="button" disabled={invalid || !instanceId || test.state === 'running'} onClick={() => void runTest()}>{test.state === 'running' ? t('settings.testing') : t('settings.intent.test')}</Button>
        <Button type="button" onClick={() => void reset()}>{confirmReset ? t('workflow.router.confirmReset') : t('workflow.router.reset')}</Button>
        {state === 'saved' && <span role="status" className="text-xs text-hud-ok">{t('workflow.saved')}</span>}
        {state === 'error' && <span role="alert" className="text-xs text-hud-danger">{t(`workflow.errors.${errCode}`, { defaultValue: t('workflow.errors.error') })}</span>}
      </div>
      <div role="status" className="text-sm" data-testid="intent-test-result">
        {test.state === 'done' && (
          <ul className={test.ok ? 'text-hud-ok' : 'text-hud-danger'}>
            <li>{t('settings.testReachable')} : {mark(test.reachable)}</li>
            <li>{t('settings.testModel')} : {mark(test.modelFound)}</li>
            <li>{t('settings.intent.testJson')} : {mark(test.jsonOutput)}</li>
            {test.code && <li>{t(`errors.${test.code}`, { defaultValue: test.code })}</li>}
          </ul>
        )}
        {test.state === 'fail' && <span className="text-hud-danger">{t('settings.testFail', { reason: test.reason })}</span>}
      </div>
    </div>
  );
}
