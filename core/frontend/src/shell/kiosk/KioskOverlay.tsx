import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../../components/Icon';
import { useAuth } from '../../auth/session';
import { leaveKioskView } from '../../auth/lock';
import { useDesktop } from '../../store/desktop';
import { useDesktopAlertsStore } from '../../store/desktopAlerts';
import { KIOSK_INTERVALS_SEC, useKiosk } from '../../store/kiosk';
import { useDescribeEvent } from '../eventText';
import { Popover } from '../Popover';
import { selectCriticalAlerts, useKioskActivity, useKioskCriticalLock, useKioskCycle } from './useKioskCycle';
import { useWakeLock } from './useWakeLock';

const btn = 'grid h-7 min-w-7 place-items-center rounded-md px-1.5 text-hud-muted transition hover:bg-hud-accent/20 hover:text-hud-primary';

function Clock({ locale }: { locale: string }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const id = setInterval(() => setNow(new Date()), 5_000); return () => clearInterval(id); }, []);
  return <time dateTime={now.toISOString()} className="tabular-nums text-sm tracking-widest text-hud-primary">{now.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}</time>;
}

/** Quitte le mode Kiosque ; si la session est verrouillée, le mot de passe est d'abord demandé. */
export function exitKiosk() {
  if (useAuth.getState().lock) useAuth.setState({ askUnlock: true });
  else leaveKioskView();
}

/**
 * Mur d'écrans : bandeau HUD ultra-compact (horloge, bureau actif, alertes critiques défilantes, sortie),
 * barre de progression de la rotation, panneau de réglage. Le Dock et les en-têtes de fenêtre sont gérés par `Desktop`/`Window`.
 */
export function KioskOverlay() {
  const { t, i18n } = useTranslation();
  const describe = useDescribeEvent();
  const kiosk = useKiosk();
  const desktop = useDesktop((s) => s.desktops.find((d) => d.id === s.activeId));
  const count = useDesktop((s) => s.desktops.length);
  const alertsMap = useDesktopAlertsStore((s) => s.alerts);
  const critical = selectCriticalAlerts(alertsMap);
  const [panel, setPanel] = useState(false);

  useWakeLock();
  useKioskActivity();
  useKioskCriticalLock();
  const { running, locked } = useKioskCycle();

  useEffect(() => {
    // Dialogue de déverrouillage ouvert : Échap le referme (géré par le dialogue).
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !useAuth.getState().askUnlock) exitKiosk(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const showBar = kiosk.cycle && count > 1;
  const text = critical.map((a) => describe(a.event)).join('   •   ');
  const wakeProblem = kiosk.wakeLock === 'unsupported' || kiosk.wakeLock === 'failed';
  const fullscreenOk = typeof document !== 'undefined' && !!document.documentElement.requestFullscreen;

  return (
    <>
      {showBar && (
        <div className="pointer-events-none fixed inset-x-0 top-0 z-[7700] h-0.5 bg-hud-border" aria-hidden="true">
          <div key={`${desktop?.id}:${kiosk.paused ? 'p' : 'r'}:${running ? 1 : 0}`} className="hud-progress h-full bg-hud-accent shadow-hud-glow" data-testid="kiosk-progress"
            data-paused={!running} style={{ animationDuration: `${kiosk.intervalSec}s` }} />
        </div>
      )}
      <header className="hud-glass-strong fixed inset-x-0 top-0 z-[7600] flex h-9 items-center gap-3 border-b border-hud-border px-3" data-testid="kiosk-ticker" aria-label={t('kiosk.ticker')}>
        <div className="flex shrink-0 items-center gap-2 text-sm text-hud-primary">
          <Icon name={desktop?.icon ?? 'monitor'} size={15} />
          <span className="max-w-48 truncate tracking-wide" data-testid="kiosk-desktop-name">{desktop?.name}</span>
        </div>
        <Clock locale={i18n.language} />
        <div className="relative min-w-0 flex-1 overflow-hidden text-sm" role="status" aria-live="polite" data-testid="kiosk-alerts">
          {critical.length === 0 ? (
            <span className="text-hud-muted">{t('kiosk.noAlerts')}</span>
          ) : (
            <span className="hud-marquee inline-block whitespace-nowrap text-hud-danger" style={{ animationDuration: `${Math.max(14, text.length * 0.22)}s` }}>
              <Icon name="alert" size={14} className="mr-1 inline" />{text}
            </span>
          )}
        </div>
        {critical.length > 0 && (
          <button className={`${btn} text-xs text-hud-danger`} data-testid="kiosk-ack" onClick={() => critical.forEach((a) => useDesktopAlertsStore.getState().ack(a.key))}>{t('kiosk.ack')}</button>
        )}
        {locked && <span className="shrink-0 text-xs text-hud-danger" data-testid="kiosk-locked">{t('kiosk.locked')}</span>}
        {kiosk.paused && !locked && <span className="shrink-0 text-xs text-hud-muted" data-testid="kiosk-paused">{t('kiosk.paused')}</span>}
        {wakeProblem && <span className="shrink-0 text-hud-warn" title={t(kiosk.wakeLock === 'unsupported' ? 'kiosk.wakeUnsupported' : 'kiosk.wakeFailed')} role="img" aria-label={t('kiosk.wakeWarning')} data-testid="kiosk-wake-warning"><Icon name="alert" size={14} /></span>}
        <div className="relative flex shrink-0 items-center gap-1">
          {fullscreenOk && <button className={btn} aria-label={t('kiosk.fullscreen')} title={t('kiosk.fullscreen')} onClick={() => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => undefined)}><Icon name="expand" size={15} /></button>}
          <button className={btn} aria-label={t('kiosk.settings')} aria-expanded={panel} title={t('kiosk.settings')} data-testid="kiosk-settings" onClick={() => setPanel((v) => !v)}><Icon name="sliders" size={15} /></button>
          <button className={`${btn} gap-1 text-xs`} aria-label={t('kiosk.exit')} title={`${t('kiosk.exit')} (Esc)`} data-testid="kiosk-exit" onClick={exitKiosk}><Icon name="x" size={15} />{t('kiosk.exitShort')}</button>
          <Popover open={panel} onClose={() => setPanel(false)} className="w-64">
            <div className="space-y-3 p-1 text-sm" data-testid="kiosk-panel">
              <label className="flex items-center justify-between gap-2">
                <span>{t('kiosk.cycle')}</span>
                <input type="checkbox" checked={kiosk.cycle} onChange={(e) => kiosk.setPrefs({ cycle: e.target.checked })} data-testid="kiosk-cycle" />
              </label>
              <label className="flex items-center justify-between gap-2">
                <span>{t('kiosk.interval')}</span>
                <select className="rounded-md border border-hud-border bg-hud-surface px-2 py-1 text-sm text-hud-text" value={kiosk.intervalSec} disabled={!kiosk.cycle}
                  onChange={(e) => kiosk.setPrefs({ intervalSec: Number(e.target.value) })} data-testid="kiosk-interval">
                  {[...new Set<number>([...KIOSK_INTERVALS_SEC, kiosk.intervalSec])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{t('kiosk.seconds', { n })}</option>)}
                </select>
              </label>
              <label className="flex items-start justify-between gap-2">
                <span>{t('kiosk.lockOnCritical')}<span className="block text-xs text-hud-muted">{t('kiosk.lockHint')}</span></span>
                <input type="checkbox" checked={kiosk.lockOnCritical} onChange={(e) => kiosk.setPrefs({ lockOnCritical: e.target.checked })} data-testid="kiosk-lock" />
              </label>
            </div>
          </Popover>
        </div>
      </header>
    </>
  );
}
