import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { apiFetch } from '../../auth/session';
import { Button, inputClass } from '../../components/ui';
import { Field, Notice, Section, errText, formatBytes, useSaveSettings, useSettings, type Settings } from './shared';
import { NumberInput, inRange } from './NumberInput';
import { useDraft } from './useDraft';

interface DbStats { available: boolean; dataBytes?: number; storageBytes?: number; indexBytes?: number; collections?: { name: string; count: number; storageBytes: number }[] }
const TIMEZONES = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? ['America/Toronto', 'UTC'];
const CHANNELS = ['discord', 'slack', 'gotify', 'ntfy', 'voipms'] as const;

function DbStatsPanel() {
  const { t } = useTranslation();
  const { data } = useQuery({ queryKey: ['system-db-stats'], queryFn: () => apiFetch<DbStats>('/api/system/db-stats'), refetchInterval: 60_000 });
  if (!data?.available) return null;
  return (
    <Section title={t('system.general.dbStats')} hint={t('system.general.dbStatsHint')}>
      <p className="text-sm">{t('system.general.dbTotals', { data: formatBytes(data.dataBytes ?? 0), storage: formatBytes(data.storageBytes ?? 0), index: formatBytes(data.indexBytes ?? 0) })}</p>
      <table className="w-full text-xs">
        <thead><tr className="hud-label text-left"><th className="py-1 font-normal">{t('system.general.collection')}</th><th className="font-normal">{t('system.general.documents')}</th><th className="text-right font-normal">{t('system.general.storage')}</th></tr></thead>
        <tbody>{(data.collections ?? []).slice(0, 12).map((c) => <tr key={c.name} className="border-t border-hud-border/60"><td className="py-1 font-mono">{c.name}</td><td>{c.count}</td><td className="text-right">{formatBytes(c.storageBytes)}</td></tr>)}</tbody>
      </table>
    </Section>
  );
}

export default function GeneralSection() {
  const { t } = useTranslation();
  const { data } = useSettings();
  const save = useSaveSettings();
  const g = useDraft<Settings['general']>(data?.settings.general);
  const sec = useDraft<Settings['security']>(data?.settings.security);
  const n = useDraft<Settings['notifications']>(data?.settings.notifications);
  const [newUrl, setNewUrl] = useState('');
  const [test, setTest] = useState<'idle' | 'ok' | 'fail'>('idle');
  const testNotif = useMutation({
    mutationFn: () => apiFetch('/api/system/notify-test', { method: 'POST' }),
    onSuccess: () => setTest('ok'), onError: () => setTest('fail'),
  });
  if (!data || !g.draft || !sec.draft || !n.draft) return <p className="text-sm text-hud-muted">{t('common.loading')}</p>;
  const gd = g.draft, sd = sec.draft, nd = n.draft;
  const pp = sd.passwordPolicy;

  const valid = gd.instanceName.trim().length > 0 && inRange(gd.metricsRetentionDays, 1, 365) && inRange(gd.eventsRetentionDays, 1, 365)
    && inRange(sd.sessionDurationHours, 1, 720) && inRange(sd.auditRetentionDays, 1, 3650) && inRange(pp.minLength, 8, 128);
  function submit() {
    const patch: Record<string, Record<string, unknown>> = {};
    const gdiff = g.diff(); const sdiff = sec.diff(); const ndiff: Record<string, unknown> = { ...n.diff() };
    delete ndiff.url;
    if (newUrl) ndiff.url = newUrl;
    if (Object.keys(gdiff).length) patch.general = gdiff;
    if (Object.keys(sdiff).length) patch.security = sdiff;
    if (Object.keys(ndiff).length) patch.notifications = ndiff;
    if (Object.keys(patch).length) save.mutate(patch, { onSuccess: () => setNewUrl('') });
  }
  const urlSet = data.settings.notifications.url !== '';

  return (
    <form onSubmit={(e) => { e.preventDefault(); if (valid) submit(); }}>
      <Section title={t('system.general.identity')}>
        <Field label={t('system.general.instanceName')}><input className={inputClass} value={gd.instanceName} maxLength={80} onChange={(e) => g.set('instanceName', e.target.value)} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('system.general.timezone')}>
            <select className={inputClass} value={gd.timezone} onChange={(e) => g.set('timezone', e.target.value)}>
              {[...new Set([...TIMEZONES, gd.timezone])].map((z) => <option key={z} value={z}>{z}</option>)}
            </select>
          </Field>
          <Field label={t('system.general.defaultLanguage')}>
            <select className={inputClass} value={gd.defaultLanguage} onChange={(e) => g.set('defaultLanguage', e.target.value as 'fr' | 'en')}><option value="fr">Français</option><option value="en">English</option></select>
          </Field>
        </div>
      </Section>

      <Section title={t('system.general.retention')} hint={t('system.general.retentionHint')}>
        <div className="grid grid-cols-3 gap-3">
          <Field label={t('system.general.metricsDays')}><NumberInput label={t('system.general.metricsDays')} value={gd.metricsRetentionDays} min={1} max={365} onChange={(v) => g.set('metricsRetentionDays', v)} /></Field>
          <Field label={t('system.general.eventsDays')}><NumberInput label={t('system.general.eventsDays')} value={gd.eventsRetentionDays} min={1} max={365} onChange={(v) => g.set('eventsRetentionDays', v)} /></Field>
          <Field label={t('system.general.auditDays')}><NumberInput label={t('system.general.auditDays')} value={sd.auditRetentionDays} min={1} max={3650} onChange={(v) => sec.set('auditRetentionDays', v)} /></Field>
        </div>
      </Section>

      <DbStatsPanel />

      <Section title={t('system.security.title')} hint={t('system.security.hint')}>
        <Field label={t('system.security.sessionHours')} hint={t('system.security.sessionHint')}><NumberInput label={t('system.security.sessionHours')} value={sd.sessionDurationHours} min={1} max={720} onChange={(v) => sec.set('sessionDurationHours', v)} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('system.security.minLength')}><NumberInput label={t('system.security.minLength')} value={pp.minLength} min={8} max={128} onChange={(v) => sec.set('passwordPolicy', { ...pp, minLength: v })} /></Field>
          <div className="flex flex-col gap-1.5 pt-5 text-sm">
            {(['requireMixedCase', 'requireDigit', 'requireSymbol'] as const).map((k) => (
              <label key={k} className="flex items-center gap-2"><input type="checkbox" checked={pp[k]} onChange={(e) => sec.set('passwordPolicy', { ...pp, [k]: e.target.checked })} className="accent-[var(--hud-accent)]" />{t(`system.security.${k}`)}</label>
            ))}
          </div>
        </div>
        <label className="flex items-center gap-2 text-sm opacity-70"><input type="checkbox" checked={false} disabled />{t('system.security.publicSignup')}</label>
      </Section>

      <Section title={t('system.notify.title')} hint={t('system.notify.hint')}>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={nd.enabled} onChange={(e) => n.set('enabled', e.target.checked)} className="accent-[var(--hud-accent)]" />{t('system.notify.enabled')}</label>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('system.notify.channel')}>
            <select className={inputClass} value={nd.channel} onChange={(e) => { n.set('channel', e.target.value as Settings['notifications']['channel']); setNewUrl(''); }}>
              {CHANNELS.map((c) => <option key={c} value={c}>{t(`system.notify.channels.${c}`)}</option>)}
            </select>
          </Field>
          <Field label={t('system.notify.minSeverity')}>
            <select className={inputClass} value={nd.minSeverity} onChange={(e) => n.set('minSeverity', e.target.value as Settings['notifications']['minSeverity'])}>
              {(['warning', 'error', 'critical'] as const).map((s) => <option key={s} value={s}>{t(`system.notify.severity.${s}`)}</option>)}
            </select>
          </Field>
        </div>
        {nd.channel === 'voipms' ? (
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('system.notify.voipmsInstance')}><input className={inputClass} value={nd.voipmsInstanceId} maxLength={40} onChange={(e) => n.set('voipmsInstanceId', e.target.value)} /></Field>
            <Field label={t('system.notify.smsTo')}><input className={inputClass} value={nd.smsTo} inputMode="tel" maxLength={20} onChange={(e) => n.set('smsTo', e.target.value)} /></Field>
          </div>
        ) : (
          <Field label={t('system.notify.url')} hint={urlSet && nd.channel === data.settings.notifications.channel ? t('system.notify.urlSet') : t('system.notify.urlHint')}>
            <input type="password" className={inputClass} value={newUrl} autoComplete="off" placeholder={urlSet && nd.channel === data.settings.notifications.channel ? '********' : 'https://…'} maxLength={2048} onChange={(e) => setNewUrl(e.target.value)} />
          </Field>
        )}
        <div className="flex items-center gap-3">
          <Button disabled={testNotif.isPending} onClick={() => { setTest('idle'); testNotif.mutate(); }}>{t('system.notify.test')}</Button>
          {test === 'ok' && <Notice kind="ok">{t('system.notify.testOk')}</Notice>}
          {test === 'fail' && <Notice kind="error">{t('system.notify.testFail')}</Notice>}
        </div>
        <p className="text-xs text-hud-muted">{t('system.notify.saveFirst')}</p>
      </Section>

      <div className="sticky bottom-0 flex items-center justify-end gap-3 border-t border-hud-border bg-hud-surface py-2">
        {save.isError && <Notice kind="error">{errText(t, save.error)}</Notice>}
        {save.isSuccess && <Notice kind="ok">{t('system.saved')}</Notice>}
        <Button type="submit" variant="primary" disabled={!valid || save.isPending}>{t('common.save')}</Button>
      </div>
    </form>
  );
}
