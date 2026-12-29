import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError } from '../../auth/session';
import { Button } from '../../components/ui';
import { LICENSE_QK, useLicense, type Edition, type LicenseStatus } from '../../store/license';
import { Notice, Section } from './shared';

const BADGE: Record<Edition, string> = {
  community: 'border-hud-border text-hud-muted',
  pro: 'border-hud-primary text-hud-primary shadow-hud-glow',
  enterprise: 'border-hud-warn text-hud-warn',
};
const fmt = (d: string | null, lng: string) => (d ? new Date(d).toLocaleDateString(lng) : null);

function UsageGauge({ st }: { st: LicenseStatus }) {
  const { t } = useTranslation();
  const unlimited = st.maxInstances === -1;
  const pct = unlimited ? 0 : Math.min(100, Math.round((st.currentInstances / st.maxInstances) * 100));
  const tone = pct >= 100 ? 'bg-hud-danger' : pct >= 90 ? 'bg-hud-warn' : 'bg-hud-primary';
  return (
    <div className="flex flex-col gap-1">
      <p className="text-sm text-hud-primary" data-testid="license-usage">
        {unlimited ? t('system.license.usageUnlimited', { current: st.currentInstances }) : t('system.license.usage', { current: st.currentInstances, max: st.maxInstances })}
      </p>
      <div role="progressbar" aria-label={t('system.license.usageLabel')} aria-valuemin={0} aria-valuemax={unlimited ? undefined : st.maxInstances}
        aria-valuenow={st.currentInstances} className="h-2 w-full overflow-hidden rounded bg-hud-border/40">
        <div className={`h-full ${tone}`} style={{ width: unlimited ? '100%' : `${pct}%`, opacity: unlimited ? 0.35 : 1 }} />
      </div>
      {!unlimited && st.currentInstances > st.maxInstances && <p className="text-xs text-hud-warn">{t('system.license.overQuota')}</p>}
    </div>
  );
}

function InstanceIdentity({ id, checkin }: { id: string; checkin: LicenseStatus['checkin'] }) {
  const { t, i18n } = useTranslation();
  const [copied, setCopied] = useState(false);
  const copy = async () => { try { await navigator.clipboard.writeText(id); setCopied(true); } catch { /* HTTP simple : l'identifiant reste sélectionnable */ } };
  const date = checkin?.lastCheckinAt ? new Date(checkin.lastCheckinAt).toLocaleString(i18n.language) : null;
  return (
    <Section title={t('system.license.identityTitle')} hint={t('system.license.identityHint')}>
      <div className="flex flex-wrap items-center gap-2">
        <code data-testid="instance-id" className="select-all break-all font-mono text-xs text-hud-text">{id}</code>
        <Button onClick={() => void copy()}>{copied ? t('system.license.copiedId') : t('system.license.copyId')}</Button>
      </div>
      {checkin && (
        <p data-testid="license-checkin" className="text-xs text-hud-muted">
          {!checkin.enabled ? t('system.license.checkinOff')
            : !date ? t('system.license.checkinNever')
              : checkin.lastResult === 'OK' ? t('system.license.checkinOk', { date })
                : t('system.license.checkinFailed', { date, code: checkin.lastResult })}
        </p>
      )}
    </Section>
  );
}

export default function LicenseSection() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const { data: st, isLoading, isError } = useLicense();
  const [key, setKey] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const errCode = (e: unknown) => t(`system.license.errors.${e instanceof ApiError ? (e.code ?? e.message) : 'generic'}`, { defaultValue: t('system.errors.generic') });

  const activate = useMutation({
    mutationFn: () => apiFetch<LicenseStatus>('/api/system/license/activate', { method: 'POST', json: { key: key.trim() } }),
    onSuccess: (s) => { qc.setQueryData(LICENSE_QK, s); setKey(''); },
  });
  const remove = useMutation({
    mutationFn: () => apiFetch<LicenseStatus>('/api/system/license', { method: 'DELETE' }),
    onSuccess: (s) => { qc.setQueryData(LICENSE_QK, s); setConfirmRemove(false); },
  });

  if (isLoading) return <p className="text-sm text-hud-muted">{t('common.loading')}</p>;
  if (isError || !st) return <Notice kind="error">{t('system.errors.generic')}</Notice>;
  const lng = i18n.language;
  const shown: Edition = st.edition;

  return (
    <div className="flex flex-col">
      {st.state === 'grace_period' && (
        <div role="alert" data-testid="license-grace" className="mb-4 rounded-md border border-hud-warn bg-hud-warn/10 p-3 text-sm text-hud-warn">
          {t('system.license.grace', { days: st.graceDaysRemaining, date: fmt(st.graceEndsAt, lng) })}
        </div>
      )}
      {st.state === 'expired' && (
        <div role="alert" data-testid="license-expired" className="mb-4 rounded-md border border-hud-danger bg-hud-danger/10 p-3 text-sm text-hud-danger">
          {t('system.license.expiredBanner', { date: fmt(st.expiresAt, lng) })}
        </div>
      )}

      <Section title={t('system.license.status')} hint={t('system.license.statusHint')}>
        <div className="flex flex-wrap items-center gap-3">
          <span data-testid="license-badge" className={`rounded-full border px-3 py-1 text-xs font-semibold tracking-wide ${BADGE[shown]}`}>{t(`system.license.editions.${shown}`)}</span>
          <span className="text-xs text-hud-muted">{t(`system.license.states.${st.state}`)}</span>
        </div>
        <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm md:grid-cols-2">
          <div><dt className="hud-label">{t('system.license.licensedTo')}</dt><dd>{st.licensedTo ?? '—'}</dd></div>
          <div><dt className="hud-label">{t('system.license.licenseId')}</dt><dd className="break-all font-mono text-xs">{st.licenseId ?? '—'}</dd></div>
          <div><dt className="hud-label">{t('system.license.expiresAt')}</dt><dd>{st.licensedTo ? (fmt(st.expiresAt, lng) ?? t('system.license.perpetual')) : '—'}</dd></div>
          <div><dt className="hud-label">{t('system.license.supportUntil')}</dt><dd>{fmt(st.supportUntil, lng) ?? '—'}</dd></div>
          {st.state === 'active' && st.daysRemaining != null && <div><dt className="hud-label">{t('system.license.daysLeft')}</dt><dd>{t('system.license.days', { count: st.daysRemaining })}</dd></div>}
        </dl>
      </Section>

      <Section title={t('system.license.usageTitle')}><UsageGauge st={st} /></Section>

      <Section title={t('system.license.featuresTitle')}>
        <ul className="grid grid-cols-1 gap-1 text-sm md:grid-cols-2">
          {st.availableFeatures.map((f) => {
            const on = st.features.includes(f);
            return (
              <li key={f} data-testid={`feature-${f}`} data-enabled={on} className={`flex items-center gap-2 ${on ? 'text-hud-ok' : 'text-hud-muted'}`}>
                <span aria-hidden="true">{on ? '✓' : '✗'}</span>
                <span>{t(`system.license.features.${f}`)}</span>
                <span className="sr-only">{on ? t('system.license.featureOn') : t('system.license.featureOff')}</span>
              </li>
            );
          })}
        </ul>
      </Section>

      {st.instanceId && <InstanceIdentity id={st.instanceId} checkin={st.checkin} />}

      <Section title={t('system.license.activateTitle')} hint={t('system.license.activateHint')}>
        <textarea value={key} onChange={(e) => setKey(e.target.value)} rows={4} spellCheck={false} autoComplete="off" maxLength={4096}
          aria-label={t('system.license.keyLabel')} placeholder="OLOGIC-V1.…" data-testid="license-key"
          className="w-full rounded-md border border-hud-border bg-hud-bg/40 px-2.5 py-1.5 font-mono text-xs text-hud-text placeholder:text-hud-muted focus:border-hud-accent" />
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" disabled={!key.trim() || activate.isPending} onClick={() => activate.mutate()}>
            {activate.isPending ? t('system.license.activating') : t('system.license.activate')}
          </Button>
          {st.licensedTo && !confirmRemove && <Button onClick={() => setConfirmRemove(true)}>{t('system.license.remove')}</Button>}
          {confirmRemove && (
            <>
              <span className="text-xs text-hud-warn">{t('system.license.removeConfirm')}</span>
              <Button variant="danger" disabled={remove.isPending} onClick={() => remove.mutate()}>{t('system.license.removeYes')}</Button>
              <Button onClick={() => setConfirmRemove(false)}>{t('common.cancel')}</Button>
            </>
          )}
        </div>
        {activate.isError && <Notice kind="error">{errCode(activate.error)}</Notice>}
        {activate.isSuccess && <Notice kind="ok">{t('system.license.activated')}</Notice>}
        {remove.isError && <Notice kind="error">{errCode(remove.error)}</Notice>}
      </Section>
    </div>
  );
}
