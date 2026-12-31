import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass } from '../components/ui';
import { setupFetch } from './api';
import type { WizardState } from './state';

interface Found { url: string; models: string[] }

export function IntegrationsStep({ state, set, hostsWithOllama }: { state: WizardState; set: (p: Partial<WizardState>) => void; hostsWithOllama: string[] }) {
  const { t } = useTranslation();
  const n = state.notification;
  const [found, setFound] = useState<Found[] | null>(null);
  const [busy, setBusy] = useState(false);
  const field = (key: string, label: string, opts: { type?: string; placeholder?: string } = {}) => (
    <label className="flex flex-col gap-1" key={key}><span className="hud-label">{label}</span>
      <input className={inputClass} type={opts.type ?? 'text'} value={n.config[key] ?? ''} placeholder={opts.placeholder} autoComplete="off"
        onChange={(e) => set({ notification: { ...n, config: { ...n.config, [key]: e.target.value } } })} /></label>
  );

  async function detect() {
    setBusy(true);
    try { setFound((await setupFetch<{ found: Found[] }>('detect-ollama', { json: { hosts: hostsWithOllama } })).found); } catch { setFound([]); } finally { setBusy(false); }
  }
  const applyOllama = (f: Found, model: string) => set({ ai: { providerType: 'ollama', baseUrl: f.url, modelName: model, apiKey: '' } });
  const ai = state.ai;

  return (
    <div className="flex flex-col gap-5">
      <h2 className="text-base font-semibold text-hud-primary">{t('wizard.integrations.heading')} <span className="text-xs font-normal text-hud-muted">({t('wizard.integrations.optional')})</span></h2>

      <section className="flex flex-col gap-2">
        <label className="flex flex-col gap-1"><span className="hud-label">{t('wizard.integrations.channel')}</span>
          <select className={inputClass} value={n.driver} onChange={(e) => set({ notification: { driver: e.target.value as typeof n.driver, config: {} } })}>
            <option value="">{t('wizard.integrations.none')}</option>
            <option value="discord">{t('wizard.integrations.discord')}</option>
            <option value="smtp">{t('wizard.integrations.smtp')}</option>
          </select></label>
        {n.driver === 'discord' && field('webhookUrl', t('wizard.integrations.webhookUrl'), { type: 'password', placeholder: 'https://discord.com/api/webhooks/…' })}
        {n.driver === 'smtp' && (
          <div className="grid gap-2 sm:grid-cols-2">
            {field('host', t('wizard.integrations.host'))}{field('port', t('wizard.integrations.port'), { type: 'number', placeholder: '587' })}
            {field('username', t('wizard.integrations.username'))}{field('password', t('wizard.integrations.password'), { type: 'password' })}
            {field('fromAddress', t('wizard.integrations.fromAddress'), { type: 'email' })}{field('defaultRecipients', t('wizard.integrations.defaultRecipients'))}
          </div>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="hud-label">{t('wizard.integrations.ai')}</h3>
        <div><Button disabled={busy} onClick={() => void detect()}>{busy ? t('wizard.integrations.detecting') : t('wizard.integrations.detect')}</Button></div>
        {found && found.length === 0 && <p className="text-xs text-hud-muted">{t('wizard.integrations.notFound')}</p>}
        {found?.map((f) => (
          <div key={f.url} className="flex flex-wrap items-center gap-2 rounded-md border border-hud-border p-2 text-sm">
            <span className="text-hud-ok">{t('wizard.integrations.found', { url: f.url })}</span>
            <select aria-label={t('wizard.integrations.model')} className={`${inputClass} !w-auto`} defaultValue="" onChange={(e) => e.target.value && applyOllama(f, e.target.value)}>
              <option value="">{t('wizard.integrations.model')}…</option>
              {f.models.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
            {ai?.baseUrl === f.url && <span className="text-xs text-hud-ok">✓ {ai.modelName}</span>}
          </div>
        ))}
        <details className="rounded-md border border-hud-border p-2">
          <summary className="cursor-pointer text-sm text-hud-muted">{t('wizard.integrations.cloud')}</summary>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            <label className="flex flex-col gap-1"><span className="hud-label">{t('wizard.integrations.provider')}</span>
              <select className={inputClass} value={ai?.providerType ?? 'anthropic'} onChange={(e) => set({ ai: { providerType: e.target.value as 'anthropic', baseUrl: ai?.baseUrl ?? '', modelName: ai?.modelName ?? '', apiKey: ai?.apiKey ?? '' } })}>
                <option value="anthropic">anthropic</option><option value="openai-compatible">openai-compatible</option>
              </select></label>
            {(['baseUrl', 'modelName', 'apiKey'] as const).map((k) => (
              <label key={k} className="flex flex-col gap-1"><span className="hud-label">{t(`wizard.integrations.${k}`)}</span>
                <input className={inputClass} type={k === 'apiKey' ? 'password' : 'text'} autoComplete="off" value={ai?.[k] ?? ''}
                  onChange={(e) => set({ ai: { providerType: ai?.providerType ?? 'anthropic', baseUrl: ai?.baseUrl ?? '', modelName: ai?.modelName ?? '', apiKey: ai?.apiKey ?? '', [k]: e.target.value } })} /></label>
            ))}
          </div>
        </details>
      </section>
    </div>
  );
}
