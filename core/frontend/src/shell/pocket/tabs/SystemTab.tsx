import { lazy, Suspense, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { apiFetch, logout, useAuth } from '../../../auth/session';
import { Icon } from '../../../components/Icon';
import { applyPwaUpdate, usePwa } from '../../../pwa/register';
import { useUpdaterStatus } from '../../../store/updater';
import { useWindows } from '../../../store/windows';
import { CORE_APPS } from '../../../apps';
import { SYSTEM_SECTIONS } from '../../../apps/system/sections';
import { useBackLayer } from '../useBackLayer';
import { VIEWPORT_PREFS, useViewportPref } from '../../../hooks/useViewportMode';

const SECTIONS = [
  { id: 'profile', icon: 'user', admin: false, C: lazy(() => import('../../../apps/profile/ProfileApp')) },
  ...SYSTEM_SECTIONS,
] as const;
// Applications du cœur sans équivalent ailleurs dans la vue Pocket (le profil et les paramètres sont les sections ci-dessus).
const APPS = CORE_APPS.filter((a) => ['events', 'instances', 'vault', 'users', 'mcpkeys', 'about'].includes(a.id));

interface SchedulerStats { enabled: boolean; limiter?: { running: number; waitingGlobal: number; waitingHosts: number } }
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
const card = 'hud-glass flex min-h-14 w-full items-center gap-3 rounded-lg border border-hud-border px-3 text-left text-sm';

/** Onglet « Système » : paramètres, mises à jour, connecteurs, scheduler, affichage, installation PWA, déconnexion. */
export function SystemTab() {
  const { t } = useTranslation();
  const role = useAuth((s) => s.user?.role);
  const isAdmin = role === 'admin';
  const open = useWindows((s) => s.open);
  const [id, setId] = useState<(typeof SECTIONS)[number]['id'] | null>(null);
  useBackLayer(!!id, 1, () => setId(null));
  const pref = useViewportPref((s) => s.preference);
  const setPref = useViewportPref((s) => s.setPreference);
  const installEvent = usePwa((s) => s.installEvent);
  const updateReady = usePwa((s) => s.updateReady);
  const { data: upd } = useUpdaterStatus();
  const { data: sched } = useQuery({ queryKey: ['scheduler-health'], queryFn: () => apiFetch<SchedulerStats>('/api/system/scheduler-stats'), enabled: isAdmin, refetchInterval: 10_000, retry: false });
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches;

  const label = (s: (typeof SECTIONS)[number]['id']) => (s === 'profile' ? t('profile.title') : t(`system.sections.${s}`));
  const current = SECTIONS.find((s) => s.id === id);
  if (current) {
    const C = current.C;
    return (
      <div className="pocket-content p-3" data-testid="pocket-system-section">
        <button className="mb-3 inline-flex min-h-11 items-center text-sm text-hud-primary" onClick={() => setId(null)}>{t('pocket.system.back')}</button>
        <h2 className="mb-3 text-base font-semibold text-hud-primary">{label(current.id)}</h2>
        <Suspense fallback={<p className="text-sm text-hud-muted">{t('common.loading')}</p>}><C /></Suspense>
      </div>
    );
  }

  const hint = (s: (typeof SECTIONS)[number]['id']) => {
    if (s === 'updates' && upd?.updateAvailable && upd.latest) return t('system.updates.badge', { version: upd.latest.version });
    if (s === 'performance') return sched?.enabled && sched.limiter ? t('pocket.system.schedulerRunning', { running: sched.limiter.running, queued: sched.limiter.waitingGlobal + sched.limiter.waitingHosts }) : sched ? t('pocket.system.schedulerUnavailable') : '';
    return '';
  };

  return (
    <div className="flex flex-col gap-5 p-3">
      <section>
        <h2 className="hud-label mb-2">{t('pocket.system.sections')}</h2>
        <ul className="flex flex-col gap-2">
          {SECTIONS.filter((s) => !s.admin || isAdmin).map((s) => (
            <li key={s.id}>
              <button className={card} data-testid={`pocket-system-${s.id}`} onClick={() => setId(s.id)}>
                <Icon name={s.icon} size={18} className="text-hud-primary" />
                <span className="min-w-0 flex-1"><span className="block">{s.id === 'performance' ? t('pocket.system.scheduler') : label(s.id)}</span>{hint(s.id) && <span className="block truncate text-xs text-hud-muted">{hint(s.id)}</span>}</span>
                <Icon name="chevronRight" size={16} className="text-hud-muted" />
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h2 className="hud-label mb-2">{t('pocket.system.apps')}</h2>
        <ul className="flex flex-col gap-2">
          {APPS.filter((a) => (!a.adminOnly || isAdmin) && (!a.roles || (!!role && a.roles.includes(role)))).map((a) => (
            <li key={a.id}>
              <button className={card} data-testid={`pocket-app-${a.id}`} onClick={() => open({ appId: a.id })}>
                <Icon name={a.icon} size={18} className="text-hud-primary" />
                <span className="min-w-0 flex-1">{t(`apps.${a.id}`)}</span>
                <Icon name="chevronRight" size={16} className="text-hud-muted" />
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h2 className="hud-label mb-2">{t('pocket.system.display')}</h2>
        <div role="radiogroup" aria-label={t('viewport.label')} className="grid grid-cols-3 gap-1">
          {VIEWPORT_PREFS.map((p) => (
            <button key={p} role="radio" aria-checked={pref === p} onClick={() => setPref(p)}
              className={`min-h-11 rounded-md border border-hud-border px-1 text-xs ${pref === p ? 'bg-hud-accent text-hud-accent-contrast' : 'text-hud-muted'}`}>{t(`viewport.${p}`)}</button>
          ))}
        </div>
      </section>

      <section>
        <h2 className="hud-label mb-2">{t('pocket.system.app')}</h2>
        <div className="flex flex-col gap-2">
          {updateReady && <button className={card} onClick={applyPwaUpdate}><Icon name="download" size={18} className="text-hud-primary" />{t('pwa.updateReady')} {t('pwa.updateAction')}</button>}
          {installEvent && <button className={card} data-testid="pwa-install" onClick={() => void installEvent.prompt()}><Icon name="download" size={18} className="text-hud-primary" />{t('pwa.install')}</button>}
          {!installEvent && !standalone && isIos() && <p className="text-xs text-hud-muted">{t('pwa.installIos')}</p>}
        </div>
      </section>

      <button className={`${card} text-hud-danger`} data-testid="pocket-logout" onClick={() => void logout()}><Icon name="logout" size={18} />{t('shell.logout')}</button>
    </div>
  );
}
