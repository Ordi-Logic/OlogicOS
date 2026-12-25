import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { LOCALES, setLanguage } from '../i18n';
import { adoptSession } from '../auth/session';
import { Button, inputClass } from '../components/ui';
import type { Locale, User } from '../types';
import { SETUP_STATUS_KEY, SetupError, setSetupToken, setupFetch, type SetupStatus } from './api';
import { DiscoveryStep } from './DiscoveryStep';
import { IntegrationsStep } from './IntegrationsStep';
import { LicenseStep } from './LicenseStep';
import { ModulesStep, type ModulesStepStatus } from './ModulesStep';
import { RestorePanel } from './RestorePanel';
import { MongoPanel } from './MongoPanel';
import { PasswordMeter } from './PasswordMeter';
import { EMAIL_RE, buildPayload, clearResume, loadResume, saveResume, type WizardState } from './state';
import { passwordStrength } from './strength';

const STEPS = ['welcome', 'modules', 'admin', 'license', 'discovery', 'integrations', 'summary'] as const;
const PROFILES = ['homelab', 'smb', 'msp'] as const;
const zones = (): string[] => { try { return Intl.supportedValuesOf('timeZone'); } catch { return ['UTC']; } };

function initialState(lang: Locale): WizardState {
  return {
    language: lang, organizationName: '', deploymentProfile: 'homelab', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    admin: { displayName: '', email: '', password: '', confirm: '' }, keyAck: false, licenseKey: '', license: null, instances: [],
    notification: { driver: '', config: {} }, ai: null,
  };
}

/** Assistant de premier démarrage plein écran : 7 étapes, bilingue dès l'écran 1. */
export function FirstRunWizard({ status }: { status: SetupStatus }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  // Reprise après le rechargement qui suit l'étape « Modules » ; le jeton est posé avant le premier appel des étapes enfants.
  const [resume] = useState(() => { const r = loadResume(); if (r) setSetupToken(r.token); return r; });
  const [step, setStep] = useState(() => (resume ? STEPS.indexOf(resume.step) : 0));
  const [state, setState] = useState<WizardState>(() => {
    const base = initialState(i18n.language === 'en' ? 'en' : 'fr');
    return resume ? { ...base, organizationName: resume.organizationName, deploymentProfile: resume.deploymentProfile, timezone: resume.timezone } : base;
  });
  const [token, setToken] = useState(resume?.token ?? '');
  const [modules, setModules] = useState<ModulesStepStatus>({ dirty: false, busy: false });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [keyDownloaded, setKeyDownloaded] = useState(false);
  const [waitingMongo, setWaitingMongo] = useState(false);
  const patch = (p: Partial<WizardState>) => setState((s) => ({ ...s, ...p }));
  const tzList = useMemo(zones, []);

  // Après enregistrement d'une URI, le serveur se reconnecte : on interroge le statut jusqu'au retour de MongoDB.
  useEffect(() => {
    if (!waitingMongo) return;
    const id = setInterval(() => { void qc.invalidateQueries({ queryKey: SETUP_STATUS_KEY }); }, 1500);
    return () => clearInterval(id);
  }, [waitingMongo, qc]);
  useEffect(() => { if (status.mongoConnected) setWaitingMongo(false); }, [status.mongoConnected]);
  useEffect(() => { setSetupToken(token); }, [token]);

  const a = state.admin;
  const adminOk = a.displayName.trim().length > 0 && EMAIL_RE.test(a.email.trim()) && a.password.length >= 8 && a.password === a.confirm && state.keyAck;
  const current = STEPS[step]!;
  const canNext = current === 'welcome' ? state.organizationName.trim().length > 0 && status.mongoConnected && (!status.setupTokenRequired || token.length > 0)
    : current === 'admin' ? adminOk : current === 'modules' ? !modules.busy
    : current === 'license' ? !state.licenseKey.trim() || !!state.license : true;
  const last = step === STEPS.length - 1;
  const persist = useCallback((to: 'modules' | 'admin', historyId: string | null) => {
    saveResume({ organizationName: state.organizationName, deploymentProfile: state.deploymentProfile, timezone: state.timezone, token, step: to, historyId });
  }, [state.organizationName, state.deploymentProfile, state.timezone, token]);
  const go = (n: number) => { setError(null); setModules({ dirty: false, busy: false }); setStep(n); };

  async function chooseLanguage(l: Locale) { patch({ language: l }); await setLanguage(l); }

  async function downloadKey() {
    setError(null);
    try {
      const k = await setupFetch<{ masterKeyId: string; masterKey: string }>('recovery-key');
      const text = `OlogicOS — recovery key / clé de récupération\nMASTER_ENCRYPTION_KEY_ID=${k.masterKeyId}\nMASTER_ENCRYPTION_KEY=${k.masterKey}\n`;
      const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
      const el = document.createElement('a'); el.href = url; el.download = 'ologicos-recovery-key.txt'; el.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setKeyDownloaded(true);
    } catch { setError(t('wizard.admin.keyError')); }
  }

  async function launch() {
    setBusy(true); setError(null);
    try {
      const r = await setupFetch<{ accessToken: string; user: User }>('complete', { json: buildPayload(state) });
      clearResume();
      adoptSession(r.accessToken, r.user);
      void qc.invalidateQueries({ queryKey: SETUP_STATUS_KEY });
    } catch (e) {
      if (e instanceof SetupError) setError(t(`wizard.errors.${e.code}`, { defaultValue: t('wizard.errors.generic'), d: e.details.join(', ') }));
      else setError(t('wizard.errors.generic'));
    } finally { setBusy(false); }
  }

  const field = (id: string, label: string, control: ReactNode, err?: string | null) => (
    <label className="flex flex-col gap-1" htmlFor={id}><span className="hud-label">{label}</span>{control}{err && <span role="alert" className="text-xs text-hud-danger">{err}</span>}</label>
  );

  const hostsWithOllama = useMemo(() => state.instances.map((i) => i.ip), [state.instances]);

  return (
    <main className="hud-desktop grid min-h-full place-items-center overflow-auto p-4">
      <div className="hud-corners animate-hud-in isolate w-full max-w-3xl rounded-xl border border-hud-border p-6 shadow-hud-glow" aria-labelledby="wizard-title">
        <div aria-hidden="true" className="hud-glass-strong absolute inset-0 -z-10 rounded-xl" />
        <header className="mb-5 flex flex-wrap items-center gap-3">
          <img src="/logo-ologicos.svg" alt="" aria-hidden="true" className="h-9 w-auto" />
          <div className="flex-1">
            <h1 id="wizard-title" className="text-lg font-semibold tracking-[0.25em] text-hud-primary">{t('app.name')}</h1>
            <p className="text-[11px] uppercase tracking-widest text-hud-muted">{t('wizard.title')}</p>
          </div>
          <span className="rounded-full border border-hud-accent/60 px-2.5 py-0.5 text-xs text-hud-primary" data-testid="deployment-badge">{t(`wizard.mode.${status.deploymentMode}`)}</span>
          <div className="inline-flex overflow-hidden rounded-md border border-hud-border" role="group" aria-label={t('wizard.welcome.language')}>
            {LOCALES.map((l) => (
              <button key={l} type="button" aria-pressed={i18n.language === l} onClick={() => void chooseLanguage(l)}
                className={`px-2.5 py-1 text-xs uppercase ${i18n.language === l ? 'bg-hud-accent text-hud-accent-contrast' : 'text-hud-muted hover:bg-hud-accent/15'}`}>{l}</button>
            ))}
          </div>
        </header>

        <nav aria-label={t('wizard.step', { n: step + 1, total: STEPS.length })} className="mb-5">
          <ol className="flex gap-1.5">
            {STEPS.map((s, i) => (
              <li key={s} className="flex-1" aria-current={i === step ? 'step' : undefined}>
                <div className={`h-1 rounded-full ${i <= step ? 'bg-hud-accent' : 'bg-hud-border'}`} />
                <span className={`mt-1 block truncate text-[11px] ${i === step ? 'text-hud-primary' : 'text-hud-muted'}`}>{i + 1}. {t(`wizard.steps.${s}`)}</span>
              </li>
            ))}
          </ol>
        </nav>

        {current === 'welcome' && (
          <div className="flex flex-col gap-4">
            <div><h2 className="text-base font-semibold text-hud-primary">{t('wizard.welcome.heading')}</h2><p className="text-sm text-hud-muted">{t('wizard.welcome.intro')}</p></div>
            {field('org', t('wizard.welcome.org'), <input id="org" className={inputClass} value={state.organizationName} maxLength={80} placeholder={t('wizard.welcome.orgPlaceholder')} onChange={(e) => patch({ organizationName: e.target.value })} autoFocus />)}
            <fieldset><legend className="hud-label mb-1">{t('wizard.welcome.profile')}</legend>
              <div className="grid gap-2 sm:grid-cols-3">
                {PROFILES.map((p) => (
                  <label key={p} className={`cursor-pointer rounded-md border p-3 text-sm ${state.deploymentProfile === p ? 'border-hud-accent bg-hud-accent/10' : 'border-hud-border'}`}>
                    <input type="radio" name="profile" className="sr-only" checked={state.deploymentProfile === p} onChange={() => patch({ deploymentProfile: p })} />
                    <span className="block font-medium text-hud-text">{t(`wizard.profiles.${p}.name`)}</span>
                    <span className="text-xs text-hud-muted">{t(`wizard.profiles.${p}.desc`)}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            {field('tz', t('wizard.welcome.timezone'), <select id="tz" className={inputClass} value={state.timezone} onChange={(e) => patch({ timezone: e.target.value })}>{tzList.map((z) => <option key={z}>{z}</option>)}</select>)}
            {status.setupTokenRequired && (
              <div>{field('setup-token', t('wizard.welcome.token'), <input id="setup-token" className={inputClass} value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" spellCheck={false} />)}
                <p className="mt-1 text-xs text-hud-muted">{t('wizard.welcome.tokenHint')}</p></div>
            )}
            <MongoPanel status={status} onSaved={() => setWaitingMongo(true)} />
            {waitingMongo && <p role="status" className="text-xs text-hud-muted">{t('wizard.mongo.waiting')}</p>}
            <RestorePanel disabled={!status.mongoConnected || (status.setupTokenRequired && !token)} />
          </div>
        )}

        {current === 'modules' && <ModulesStep profile={state.deploymentProfile} resumeId={resume?.historyId ?? null} warnLoss={!!a.password || !!state.licenseKey || state.instances.length > 0} persist={persist} onStatus={setModules} />}

        {current === 'admin' && (
          <div className="flex flex-col gap-3">
            <h2 className="text-base font-semibold text-hud-primary">{t('wizard.admin.heading')}</h2>
            {field('adm-name', t('wizard.admin.name'), <input id="adm-name" className={inputClass} value={a.displayName} maxLength={80} autoComplete="name" onChange={(e) => patch({ admin: { ...a, displayName: e.target.value } })} />)}
            {field('adm-email', t('wizard.admin.email'), <input id="adm-email" type="email" className={inputClass} value={a.email} autoComplete="username" onChange={(e) => patch({ admin: { ...a, email: e.target.value } })} />, a.email && !EMAIL_RE.test(a.email.trim()) ? t('wizard.admin.invalidEmail') : null)}
            {field('adm-pw', t('wizard.admin.password'), <input id="adm-pw" type="password" className={inputClass} value={a.password} autoComplete="new-password" onChange={(e) => patch({ admin: { ...a, password: e.target.value } })} />)}
            <PasswordMeter password={a.password} />
            {field('adm-pw2', t('wizard.admin.confirm'), <input id="adm-pw2" type="password" className={inputClass} value={a.confirm} autoComplete="new-password" onChange={(e) => patch({ admin: { ...a, confirm: e.target.value } })} />, a.confirm && a.confirm !== a.password ? t('wizard.admin.mismatch') : null)}
            <section className="rounded-md border border-hud-border p-3">
              <h3 className="hud-label">{t('wizard.admin.keyHeading')}</h3>
              <p className="my-1 text-xs text-hud-muted">{t('wizard.admin.keyText')}</p>
              <div className="flex flex-wrap items-center gap-3">
                <Button onClick={() => void downloadKey()}>{t('wizard.admin.download')}</Button>
                {keyDownloaded && <span className="text-xs text-hud-ok">✓ {t('wizard.admin.downloaded')}</span>}
              </div>
              <label className="mt-2 flex items-center gap-2 text-sm"><input type="checkbox" checked={state.keyAck} onChange={(e) => patch({ keyAck: e.target.checked })} className="accent-[var(--hud-accent)]" />{t('wizard.admin.ack')}</label>
            </section>
          </div>
        )}

        {current === 'license' && <LicenseStep state={state} set={patch} />}
        {current === 'discovery' && <DiscoveryStep state={state} set={patch} container={status.deploymentMode === 'docker'} />}
        {current === 'integrations' && <IntegrationsStep state={state} set={patch} hostsWithOllama={hostsWithOllama} />}

        {current === 'summary' && (
          <div className="flex flex-col gap-3">
            <h2 className="text-base font-semibold text-hud-primary">{t('wizard.summary.heading')}</h2>
            <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 text-sm">
              <dt className="text-hud-muted">{t('wizard.summary.org')}</dt><dd>{state.organizationName}</dd>
              <dt className="text-hud-muted">{t('wizard.summary.profile')}</dt><dd>{t(`wizard.profiles.${state.deploymentProfile}.name`)}</dd>
              <dt className="text-hud-muted">{t('wizard.summary.language')}</dt><dd>{state.language.toUpperCase()} · {state.timezone}</dd>
              <dt className="text-hud-muted">{t('wizard.summary.admin')}</dt><dd>{a.displayName} ({a.email})</dd>
              <dt className="text-hud-muted">{t('wizard.summary.license')}</dt><dd>{t(`system.license.editions.${state.license?.edition ?? 'community'}`)}</dd>
              <dt className="text-hud-muted">{t('wizard.summary.instances')}</dt><dd>{state.instances.length ? state.instances.map((i) => `${i.name}`).join(', ') : t('wizard.summary.none')}</dd>
              <dt className="text-hud-muted">{t('wizard.summary.notification')}</dt><dd>{state.notification.driver ? t(`wizard.integrations.${state.notification.driver}`) : t('wizard.summary.none')}</dd>
              <dt className="text-hud-muted">{t('wizard.summary.ai')}</dt><dd>{state.ai?.modelName ? `${state.ai.providerType} · ${state.ai.modelName}` : t('wizard.summary.none')}</dd>
            </dl>
            {passwordStrength(a.password) < 2 && <p className="text-xs text-hud-warn">{t('wizard.admin.strengthLabel')} : {t(`wizard.admin.strength.${passwordStrength(a.password)}`)}</p>}
          </div>
        )}

        {error && <p role="alert" className="mt-4 text-sm text-hud-danger">{error}</p>}

        <footer className="mt-6 flex items-center justify-between gap-2">
          <Button disabled={step === 0 || busy || modules.busy} onClick={() => go(step - 1)}>{t('wizard.back')}</Button>
          <div className="flex gap-2">
            {current === 'integrations' && <Button onClick={() => { patch({ notification: { driver: '', config: {} }, ai: null }); go(step + 1); }}>{t('wizard.skip')}</Button>}
            {!last
              ? <Button variant={modules.dirty ? 'ghost' : 'primary'} disabled={!canNext} onClick={() => go(step + 1)}>{t(modules.dirty ? 'wizard.modules.skip' : 'wizard.next')}</Button>
              : <Button variant="primary" disabled={busy} onClick={() => void launch()}>{busy ? t('wizard.summary.launching') : t('wizard.summary.launch')}</Button>}
          </div>
        </footer>
      </div>
    </main>
  );
}
