import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@ologicos/sdk';
import { base, errText, fmtClock, PAUSES, post, useAction, useCountdown, type Snapshot } from '../useAdguard';

/** Interrupteur de protection + pause temporaire (1 min / 5 min / 15 min / 1 h) avec compte à rebours. */
export default function ProtectionControl({ instanceId, snapshot, canAct, onSnapshot }: { instanceId: string; snapshot: Snapshot | null; canAct: boolean; onSnapshot: (s: Snapshot) => void }) {
  const { t } = useTranslation('mod:adguard-home');
  const { run, busy, error } = useAction();
  const [menu, setMenu] = useState(false);
  const p = snapshot?.protection ?? null;
  const left = useCountdown(p?.enabled === false ? p.pausedUntil : null);
  const send = async (body: { enabled: boolean; durationSec?: number }) => {
    setMenu(false);
    const r = await run(() => post<{ snapshot: Snapshot }>(`${base(instanceId)}/protection`, body));
    if (r?.snapshot) onSnapshot(r.snapshot);
  };
  return (
    <div className="relative flex flex-wrap items-center gap-2" data-testid="adguard-protection">
      <span className={`text-sm ${p ? (p.enabled ? 'text-hud-ok' : 'text-hud-warn') : 'text-hud-muted'}`} data-testid="adguard-protection-state">
        {!p ? '—' : p.enabled ? t('protection.on') : left !== null ? t('protection.pausedFor', { time: fmtClock(left) }) : t('protection.off')}
      </span>
      {canAct && p && (p.enabled ? (
        <>
          <Button disabled={busy} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((v) => !v)}>{t('protection.pause')}</Button>
          {menu && (
            <ul role="menu" className="absolute left-0 top-full z-20 mt-1 min-w-40 rounded-md border border-hud-border bg-hud-surface p-1 shadow-hud-glow">
              {PAUSES.map((s) => <li key={s} role="none"><button role="menuitem" type="button" className="w-full rounded px-2 py-1 text-left text-sm hover:bg-hud-border/40" onClick={() => void send({ enabled: false, durationSec: s })}>{t(`pause.${s}`)}</button></li>)}
              <li role="none"><button role="menuitem" type="button" className="w-full rounded px-2 py-1 text-left text-sm text-hud-danger hover:bg-hud-border/40" onClick={() => void send({ enabled: false })}>{t('pause.indefinite')}</button></li>
            </ul>)}
        </>
      ) : <Button variant="primary" disabled={busy} onClick={() => void send({ enabled: true })}>{t('protection.enable')}</Button>)}
      {error && <span role="alert" className="text-xs text-hud-danger">{errText(t, error)}</span>}
    </div>
  );
}
