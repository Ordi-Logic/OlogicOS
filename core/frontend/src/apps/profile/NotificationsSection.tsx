import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../auth/session';
import { Button, inputClass } from '../../components/ui';
import type { User } from '../../types';
import { Field, Notice, Section, errText } from '../system/shared';
import { useSaveProfile } from './api';
import { disablePush, enablePush, isPushEnabled, pushBlocker, testPush, type PushBlocker } from '../../pwa/push';

type N = NonNullable<User['notifications']>;
const DEFAULTS: N = { inApp: true, email: false, sound: false, minSeverity: 'warning' };

/** Abonnement push : propre à l'appareil (permission du navigateur), distinct des préférences du compte. */
function DevicePush({ userId }: { userId: string }) {
  const { t } = useTranslation();
  const [state, setState] = useState<{ blocker: PushBlocker | null; enabled: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<'testSent' | 'refused' | 'failed' | null>(null);
  const refresh = async () => {
    const blocker = await pushBlocker();
    setState({ blocker, enabled: !blocker && (await isPushEnabled(userId)) });
  };
  useEffect(() => { void refresh().catch(() => setState({ blocker: 'noWorker', enabled: false })); }, [userId]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = (action: () => Promise<typeof message>) => {
    setBusy(true); setMessage(null);
    action().then(setMessage, () => setMessage('failed')).finally(() => { void refresh(); setBusy(false); });
  };
  return (
    <Section title={t('profile.push.title')} hint={t('profile.push.hint')}>
      {state?.blocker && <p role="status" data-testid="push-blocked" className="rounded-md border border-hud-warn/60 bg-hud-warn/10 p-2 text-sm">{t(`profile.push.blocked.${state.blocker}`)}</p>}
      {state && !state.blocker && (
        <div className="flex flex-wrap items-center gap-2">
          {state.enabled ? (
            <>
              <span className="text-sm text-hud-ok">{t('profile.push.enabled')}</span>
              <Button disabled={busy} onClick={() => run(async () => { await testPush(); return 'testSent'; })}>{t('profile.push.test')}</Button>
              <Button disabled={busy} onClick={() => run(async () => { await disablePush(); return null; })}>{t('profile.push.disable')}</Button>
            </>
          ) : <Button variant="primary" disabled={busy} data-testid="push-enable" onClick={() => run(async () => ((await enablePush(userId)) ? null : 'refused'))}>{t('profile.push.enable')}</Button>}
        </div>
      )}
      {message && <Notice kind={message === 'testSent' ? 'ok' : 'error'}>{t(`profile.push.${message}`)}</Notice>}
    </Section>
  );
}

export default function NotificationsSection() {
  const { t } = useTranslation();
  const user = useAuth((s) => s.user)!;
  const save = useSaveProfile();
  const saved: N = { ...DEFAULTS, ...user.notifications };
  const [n, setN] = useState<N>(saved);
  const dirty = (Object.keys(n) as (keyof N)[]).some((k) => n[k] !== saved[k]);
  const toggle = (k: 'inApp' | 'email' | 'sound') => (
    <label key={k} className="flex items-center gap-2 text-sm">
      <input type="checkbox" checked={n[k]} onChange={(e) => { save.reset(); setN((c) => ({ ...c, [k]: e.target.checked })); }} />{t(`profile.notifications.${k}`)}
    </label>
  );
  return (
    <>
    <form onSubmit={(e) => { e.preventDefault(); if (dirty) save.mutate({ notifications: n }); }}>
      <Section title={t('profile.sections.notifications')} hint={t('profile.notifications.hint')}>
        {(['inApp', 'email', 'sound'] as const).map(toggle)}
        <div className="max-w-xs">
          <Field label={t('profile.notifications.minSeverity')}>
            <select className={inputClass} value={n.minSeverity} onChange={(e) => { save.reset(); setN((c) => ({ ...c, minSeverity: e.target.value as N['minSeverity'] })); }}>
              {(['info', 'warning', 'error', 'critical'] as const).map((s) => <option key={s} value={s}>{t(`profile.notifications.severity.${s}`)}</option>)}
            </select>
          </Field>
        </div>
        {save.isError && <Notice kind="error">{errText(t, save.error)}</Notice>}
        {save.isSuccess && !dirty && <Notice kind="ok">{t('profile.saved')}</Notice>}
        <div><Button type="submit" variant="primary" disabled={!dirty || save.isPending}>{t('profile.save')}</Button></div>
      </Section>
    </form>
    <DevicePush userId={user.id} />
    </>
  );
}
