import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { logout, useAuth, lockSession } from '../../auth/session';
import { Icon } from '../../components/Icon';
import { LOCALES } from '../../i18n';
import { useConnection } from '../../sdk/socket';
import { VIEWPORT_PREFS, useViewportPref } from '../../hooks/useViewportMode';
import { changeLocale, changeTheme } from '../preferences';
import { Popover } from '../Popover';
import { NotificationList } from '../NotificationList';
import { useNotifications } from '../../store/notifications';
import { useWindows } from '../../store/windows';
import type { ThemeId } from '../../types';
import { usePocketHealth } from './usePocketData';

const THEMES: ThemeId[] = ['ologicos-dark', 'ologicos-light']; // le thème personnalisé se règle dans Préférences
const row = 'flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-hud-accent/15';

/** Barre supérieure compacte : logo, santé globale, connexion temps réel, profil / thème / langue / mode d'affichage. */
export function PocketHeader({ onHealthClick }: { onHealthClick: () => void }) {
  const { t, i18n } = useTranslation();
  const user = useAuth((s) => s.user)!;
  const connected = useConnection((s) => s.connected);
  const { count, critical } = usePocketHealth();
  const pref = useViewportPref((s) => s.preference);
  const setPref = useViewportPref((s) => s.setPreference);
  const [open, setOpen] = useState(false);
  const [bell, setBell] = useState(false);
  const { unread, markAllRead } = useNotifications();
  const openWindow = useWindows((s) => s.open);

  return (
    <header className="hud-glass-strong relative z-10 flex shrink-0 items-center gap-2 border-b border-hud-border px-3 pb-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
      <img src="/logo-ologicos.png" alt="" aria-hidden="true" className="h-8 w-8" />
      <span className="hidden text-sm font-semibold tracking-[0.2em] text-hud-primary min-[440px]:inline">{t('app.name')}</span>
      <div className="flex min-w-0 flex-1 justify-center">
        {count === 0 ? (
          <span data-testid="pocket-health" data-state="ok" className="inline-flex min-h-8 items-center gap-1.5 truncate rounded-full border border-hud-ok/50 bg-hud-ok/10 px-3 text-xs text-hud-ok">
            <span className="h-2 w-2 rounded-full bg-hud-ok" aria-hidden="true" />{t('pocket.health.ok')}
          </span>
        ) : (
          <button data-testid="pocket-health" data-state={critical ? 'critical' : 'warning'} onClick={onHealthClick}
            className={`inline-flex min-h-11 items-center gap-1.5 truncate rounded-full border px-3 text-xs font-medium ${critical ? 'border-hud-danger/60 bg-hud-danger/15 text-hud-danger' : 'border-hud-warn/60 bg-hud-warn/15 text-hud-warn'}`}>
            <Icon name="alert" size={14} />{t('pocket.health.incidents', { count })}
          </button>
        )}
      </div>
      <span className={`grid h-11 w-8 place-items-center ${connected ? 'text-hud-ok' : 'text-hud-danger'}`} role="img" data-connected={connected}
        aria-label={connected ? t('shell.connected') : t('shell.disconnected')}><Icon name="wifi" size={17} /></span>
      <div>
        <button className="relative grid h-11 w-11 place-items-center rounded-md text-hud-muted hover:bg-hud-accent/20 hover:text-hud-primary" aria-label={t('shell.notifications')} aria-expanded={bell} data-testid="pocket-bell"
          onClick={() => { setBell((v) => !v); markAllRead(); }}>
          <Icon name="bell" size={19} />
          {unread > 0 && <span className="absolute right-0 top-0 grid h-4 min-w-4 place-items-center rounded-full bg-hud-danger px-1 text-[10px] font-bold text-white" data-testid="pocket-unread">{unread > 9 ? '9+' : unread}</span>}
        </button>
        {/* Ancré à l'en-tête (et non au bouton) : le panneau reste dans l'écran sur un téléphone étroit. */}
        <Popover open={bell} onClose={() => setBell(false)} className="w-[min(20rem,calc(100vw-1rem))]">
          <NotificationList onHistory={() => { openWindow({ appId: 'events' }); setBell(false); }} />
        </Popover>
      </div>
      <div className="relative">
        <button className="grid h-11 w-11 place-items-center rounded-md text-hud-muted hover:bg-hud-accent/20 hover:text-hud-primary" aria-label={user.email} aria-expanded={open} data-testid="pocket-profile" onClick={() => setOpen((v) => !v)}>
          <Icon name="user" size={19} />
        </button>
        <Popover open={open} onClose={() => setOpen(false)} className="w-64">
          <p className="truncate px-2 text-sm">{user.email}</p>
          <p className="px-2 pb-1 text-xs text-hud-muted">{t(`prefs.roles.${user.role}`)}</p>
          <p className="hud-label px-2 pt-1">{t('shell.theme')}</p>
          {THEMES.map((id) => (
            <button key={id} role="radio" aria-checked={user.theme === id} className={row} onClick={() => void changeTheme(id, user.customTheme)}>
              <span className="w-4">{user.theme === id && <Icon name="check" size={14} />}</span>{t(`prefs.themes.${id}`)}
            </button>
          ))}
          <div role="group" aria-label={t('shell.language')} className="my-1 flex gap-1 px-1">
            {LOCALES.map((l) => (
              <button key={l} aria-pressed={i18n.language === l} onClick={() => void changeLocale(l)}
                className={`min-h-11 flex-1 rounded-md border border-hud-border text-xs uppercase ${i18n.language === l ? 'bg-hud-accent text-hud-accent-contrast' : 'text-hud-muted'}`}>{l}</button>
            ))}
          </div>
          <p className="hud-label px-2 pt-1">{t('viewport.label')}</p>
          {VIEWPORT_PREFS.map((p) => (
            <button key={p} role="radio" aria-checked={pref === p} className={row} data-testid={`viewport-${p}`} onClick={() => setPref(p)}>
              <span className="w-4">{pref === p && <Icon name="check" size={14} />}</span>{t(`viewport.${p}`)}
            </button>
          ))}
          <button className={row} onClick={() => { setOpen(false); void lockSession('screen'); }}><Icon name="lock" size={15} />{t('lock.now')}</button>
          <button className={`${row} hover:!bg-hud-danger/20`} onClick={() => void logout()}><Icon name="logout" size={15} />{t('shell.logout')}</button>
        </Popover>
      </div>
    </header>
  );
}
