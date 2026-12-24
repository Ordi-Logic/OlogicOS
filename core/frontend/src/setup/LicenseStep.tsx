import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass } from '../components/ui';
import { SetupError, setupFetch } from './api';
import type { LicenseInfo, WizardState } from './state';

/** Étape facultative : la clé est seulement vérifiée ici, puis activée par /complete. */
export function LicenseStep({ state, set }: { state: WizardState; set: (p: Partial<WizardState>) => void }) {
  const { t, i18n } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const info = state.license;

  async function verify() {
    setBusy(true); setError(null);
    try { set({ license: await setupFetch<LicenseInfo>('license', { json: { key: state.licenseKey.trim() } }) }); }
    catch (e) { setError(t(`system.license.errors.${e instanceof SetupError ? e.code : 'generic'}`, { defaultValue: t('wizard.errors.generic') })); }
    finally { setBusy(false); }
  }

  return (
    <div className="flex flex-col gap-3">
      <div><h2 className="text-base font-semibold text-hud-primary">{t('wizard.license.heading')}</h2><p className="text-sm text-hud-muted">{t('wizard.license.intro')}</p></div>
      <textarea value={state.licenseKey} rows={4} maxLength={4096} spellCheck={false} autoComplete="off" disabled={busy}
        aria-label={t('system.license.keyLabel')} placeholder="OLOGIC-V1.…" className={`${inputClass} font-mono text-xs`}
        onChange={(e) => { setError(null); set({ licenseKey: e.target.value, license: null }); }} />
      <div><Button disabled={!state.licenseKey.trim() || busy || !!info} onClick={() => void verify()}>{t(busy ? 'wizard.license.verifying' : 'wizard.license.verify')}</Button></div>
      {error && <p role="alert" className="text-sm text-hud-danger">{error}</p>}
      {info ? (
        <div role="status" className="rounded-md border border-hud-border p-3 text-sm">
          <p className="text-hud-ok">✓ {t('wizard.license.valid')}</p>
          <p className="text-hud-text">{t(`system.license.editions.${info.edition}`)} · {info.licensedTo}</p>
          <p className="text-xs text-hud-muted">
            {info.maxInstances === -1 ? t('wizard.license.unlimited') : t('wizard.license.max', { max: info.maxInstances })}
            {' · '}{t('system.license.expiresAt')} : {info.expiresAt ? new Date(info.expiresAt).toLocaleDateString(i18n.language) : t('system.license.perpetual')}
          </p>
        </div>
      ) : <p className="text-xs text-hud-muted">{t('wizard.license.none')}</p>}
    </div>
  );
}
