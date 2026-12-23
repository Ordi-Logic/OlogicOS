import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { logout, useAuth, lockSession } from '../auth/session';
import { Avatar } from '../components/Avatar';
import { Icon } from '../components/Icon';
import { useConnection } from '../sdk/socket';
import { useDesktop } from '../store/desktop';
import { useNotifications } from '../store/notifications';
import { LOCALES } from '../i18n';
import { VIEWPORT_PREFS, useViewportPref } from '../hooks/useViewportMode';
import { changeLocale, changeTheme } from './preferences';
import { Popover } from './Popover';
import { severityClass, useDescribeEvent } from './eventText';
import { useWindows } from '../store/windows';
import { startKiosk } from '../auth/lock';
import { useSystemNav, useUpdaterSocket, useUpdaterStatus } from '../store/updater';
import { DesktopSwitcher } from './dock/DesktopSwitcher';
import type { ThemeId } from '../types';

const THEMES: ThemeId[] = ['ologicos-dark', 'ologicos-light', 'custom'];
type Menu = 'notifications' | 'theme' | 'user' | null;

function Clock({ locale }: { locale: string }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const id = setInterval(() => setNow(new Date()), 15_000); return () => clearInterval(id); }, []);
  return <time dateTime={now.toISOString()} className="tabular-nums text-sm tracking-widest text-hud-primary">{now.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}</time>;
}

const barBtn = 'relative grid h-8 w-8 place-items-center rounded-md text-hud-muted transition hover:bg-hud-accent/20 hover:text-hud-primary';

export function TopBar() {
  const describe = useDescribeEvent();
  const { t, i18n } = useTranslation();
  const user = useAuth((s) => s.user)!;
  const viewportPref = useViewportPref((s) => s.preference);
  const setViewportPref = useViewportPref((s) => s.setPreference);
  const connected = useConnection((s) => s.connected);
  const { editing, setEditing } = useDesktop();
  const { items, unread, markAllRead } = useNotifications();
  const open = useWindows((s) => s.open);
  const [menu, setMenu] = useState<Menu>(null);
  useUpdaterSocket();
  const { data: upd } = useUpdaterStatus();
  const toggle = (m: Exclude<Menu, null>) => { setMenu((c) => (c === m ? null : m)); if (m === 'notifications') markAllRead(); };
  const close = () => setMenu(null);

  return (
    <header className="fixed inset-x-0 top-0 z-[7500] flex h-11 items-center gap-3 border-b border-hud-border px-4">
      {/* Verre sur une couche enfant : sur l'en-tête, il priverait de flou les menus déroulants. */}
      <div aria-hidden="true" className="hud-glass-strong absolute inset-0 -z-10" />
      <div className="flex items-center gap-2">
        <img src="/logo-ologicos.svg" alt="" aria-hidden="true" className="h-6 w-6 object-cover object-left" />
        <span className="text-sm font-semibold tracking-[0.25em] text-hud-primary">{t('app.name')}</span>
      </div>
      <div className="flex min-w-0 flex-1 items-center justify-center gap-4"><DesktopSwitcher /><Clock locale={i18n.language} /></div>

      <div className="flex items-center gap-1">
        <span className={`${barBtn} ${connected ? 'text-hud-ok' : 'text-hud-danger'}`} role="img" title={connected ? t('shell.connected') : t('shell.disconnected')} aria-label={connected ? t('shell.connected') : t('shell.disconnected')} data-connected={connected}>
          <Icon name="wifi" size={16} />
        </span>

        {upd?.updateAvailable && upd.latest && (
          <button className={`${barBtn} ${upd.latest.kind === 'major' ? 'text-hud-warn' : 'text-hud-primary'}`} data-testid="update-badge" data-kind={upd.latest.kind}
            aria-label={t('system.updates.badge', { version: upd.latest.version })} title={t('system.updates.badge', { version: upd.latest.version })}
            onClick={() => { useSystemNav.getState().go('updates'); open({ appId: 'system', w: 880, h: 600 }); }}>
            <Icon name="download" size={16} />
            <span className={`absolute right-0.5 top-0.5 h-2 w-2 rounded-full ${upd.latest.kind === 'major' ? 'bg-hud-warn' : 'bg-hud-primary'}`} aria-hidden="true" />
          </button>
        )}

        <button className={`${barBtn} !w-auto grid-flow-col gap-1.5 px-2 text-xs ${editing ? '!bg-hud-accent !text-hud-accent-contrast' : ''}`} aria-pressed={editing} onClick={() => setEditing(!editing)}>
          <Icon name="grid" size={15} />{editing ? t('shell.doneEditing') : t('shell.editDesktop')}
        </button>

        <button className={barBtn} aria-label={t('kiosk.enter')} title={t('kiosk.enter')} data-testid="kiosk-enter" onClick={() => { setEditing(false); void startKiosk(); }}>
          <Icon name="monitor" size={17} />
        </button>

        <div className="relative">
          <button className={barBtn} aria-label={t('shell.notifications')} aria-expanded={menu === 'notifications'} onClick={() => toggle('notifications')} data-testid="bell">
            <Icon name="bell" size={17} />
            {unread > 0 && <span className="absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-hud-danger px-1 text-[10px] font-bold text-white" data-testid="unread">{unread > 9 ? '9+' : unread}</span>}
          </button>
          <Popover open={menu === 'notifications'} onClose={close} className="w-80">
            {items.length === 0 ? <p className="p-3 text-sm text-hud-muted">{t('shell.noNotifications')}</p> : (
              <ul className="max-h-80 overflow-auto">
                {items.map((e) => (
                  <li key={e.id} className="border-b border-hud-border/50 p-2 last:border-0">
                    <p className={`hud-label ${severityClass(e.severity).text}`}>{t(`events.severity.${e.severity}`)} · {new Date(e.ts).toLocaleTimeString(i18n.language)}</p>
                    <p className="break-words text-sm">{describe(e)}</p>
                  </li>
                ))}
              </ul>
            )}
            <button className="w-full rounded-md p-2 text-center text-xs text-hud-primary hover:bg-hud-accent/15" onClick={() => { open({ appId: 'events', w: 820, h: 480 }); close(); }}>{t('apps.events')}</button>
          </Popover>
        </div>

        <div role="group" aria-label={t('shell.language')} className="mx-1 inline-flex overflow-hidden rounded-md border border-hud-border">
          {LOCALES.map((l) => (
            <button key={l} aria-pressed={i18n.language === l} onClick={() => void changeLocale(l)}
              className={`px-2 py-1 text-xs uppercase transition ${i18n.language === l ? 'bg-hud-accent text-hud-accent-contrast' : 'text-hud-muted hover:bg-hud-accent/15'}`}>{l}</button>
          ))}
        </div>

        <div className="relative">
          <button className={barBtn} aria-label={t('shell.theme')} aria-expanded={menu === 'theme'} onClick={() => toggle('theme')}><Icon name="contrast" size={17} /></button>
          <Popover open={menu === 'theme'} onClose={close} className="w-52">
            <ul role="radiogroup" aria-label={t('shell.theme')}>
              {THEMES.map((id) => (
                <li key={id}>
                  <button role="radio" aria-checked={user.theme === id} className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-hud-accent/15 ${user.theme === id ? 'text-hud-primary' : ''}`}
                    onClick={() => { void changeTheme(id, user.customTheme ?? { base: 'dark', accent: '#a78bfa' }); close(); }}>
                    <span className="w-4">{user.theme === id && <Icon name="check" size={14} />}</span>{t(`prefs.themes.${id}`)}
                  </button>
                </li>
              ))}
            </ul>
            <p className="hud-label mt-1 border-t border-hud-border px-2 pt-2">{t('viewport.label')}</p>
            <ul role="radiogroup" aria-label={t('viewport.label')}>
              {VIEWPORT_PREFS.map((p) => (
                <li key={p}>
                  <button role="radio" aria-checked={viewportPref === p} data-testid={`viewport-${p}`}
                    className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-hud-accent/15 ${viewportPref === p ? 'text-hud-primary' : ''}`}
                    onClick={() => { setViewportPref(p); close(); }}>
                    <span className="w-4">{viewportPref === p && <Icon name="check" size={14} />}</span>{t(`viewport.${p}`)}
                  </button>
                </li>
              ))}
            </ul>
          </Popover>
        </div>

        <div className="relative">
          <button className={barBtn} aria-label={user.email} aria-expanded={menu === 'user'} onClick={() => toggle('user')}>{user.avatar ? <Avatar user={user} size={22} /> : <Icon name="user" size={17} />}</button>
          <Popover open={menu === 'user'} onClose={close} className="w-60">
            <p className="hud-label px-2 pt-1">{t('shell.signedInAs')}</p>
            <div className="flex items-center gap-2 px-2 pb-2">
              <Avatar user={user} size={34} />
              <div className="min-w-0"><p className="truncate text-sm">{user.displayName ?? user.email}</p><p className="truncate text-xs text-hud-muted">{user.email} · {t(`prefs.roles.${user.role}`)}</p></div>
            </div>
            <button className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-hud-accent/15" onClick={() => { open({ appId: 'profile', w: 880, h: 600 }); close(); }}><Icon name="user" size={15} />{t('shell.myProfile')}</button>
            {user.role === 'admin' && <button className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-hud-accent/15" onClick={() => { open({ appId: 'system', w: 880, h: 600 }); close(); }}><Icon name="shield" size={15} />{t('apps.system')}</button>}
            <button className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-hud-accent/15" onClick={() => { open({ appId: 'preferences', w: 560, h: 520 }); close(); }}><Icon name="sliders" size={15} />{t('apps.preferences')}</button>
            <button className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-hud-accent/15" data-testid="lock-now" onClick={() => { close(); void lockSession('screen'); }}><Icon name="lock" size={15} />{t('lock.now')}<kbd className="ml-auto text-xs text-hud-muted">Ctrl+Alt+L</kbd></button>
            <button className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-hud-danger/20" onClick={() => void logout()}><Icon name="logout" size={15} />{t('shell.logout')}</button>
          </Popover>
        </div>
      </div>
    </header>
  );
}
