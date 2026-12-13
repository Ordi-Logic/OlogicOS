import { create } from 'zustand';

/** Intervalles proposés dans l'interface ; l'URL peut en imposer un autre (borné). */
export const KIOSK_INTERVALS_SEC = [15, 30, 60, 120] as const;
export const KIOSK_MIN_INTERVAL = 5;
export const KIOSK_MAX_INTERVAL = 600;
export const KIOSK_DEFAULT_INTERVAL = 30;
/** Inactivité avant reprise de la rotation, et durée d'affichage des barres au mouvement de la souris. */
export const KIOSK_RESUME_MS = 15_000;
export const KIOSK_CHROME_MS = 3_000;
const PREFS_KEY = 'ologicos.kiosk.prefs';

export type WakeLockState = 'idle' | 'active' | 'unsupported' | 'failed';
export interface KioskPrefs { cycle: boolean; intervalSec: number; lockOnCritical: boolean }

const clampInterval = (n: number) => Math.min(KIOSK_MAX_INTERVAL, Math.max(KIOSK_MIN_INTERVAL, Math.round(n)));

function readPrefs(): KioskPrefs {
  const def: KioskPrefs = { cycle: true, intervalSec: KIOSK_DEFAULT_INTERVAL, lockOnCritical: false };
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null') as Partial<KioskPrefs> | null;
    if (!raw || typeof raw !== 'object') return def;
    return {
      cycle: typeof raw.cycle === 'boolean' ? raw.cycle : def.cycle,
      intervalSec: Number.isFinite(raw.intervalSec) ? clampInterval(raw.intervalSec as number) : def.intervalSec,
      lockOnCritical: typeof raw.lockOnCritical === 'boolean' ? raw.lockOnCritical : def.lockOnCritical,
    };
  } catch { return def; }
}
const writePrefs = (p: KioskPrefs) => { try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* stockage indisponible */ } };

export interface KioskParams { cycle?: boolean; intervalSec?: number }
const truthy = (v: string | null) => v === 'true' || v === '1';

/** `?kiosk=true&cycle=true&interval=20` → null si le mode n'est pas demandé ; valeurs invalides ignorées, intervalle borné. */
export function parseKioskParams(search: string): KioskParams | null {
  const q = new URLSearchParams(search);
  if (!truthy(q.get('kiosk'))) return null;
  const out: KioskParams = {};
  const cycle = q.get('cycle');
  if (cycle !== null && ['true', '1', 'false', '0'].includes(cycle)) out.cycle = truthy(cycle);
  const raw = q.get('interval');
  if (raw !== null && /^\d{1,5}$/.test(raw)) out.intervalSec = clampInterval(Number(raw));
  return out;
}

interface KioskStore extends KioskPrefs {
  active: boolean;
  /** Rotation suspendue (activité de l'utilisateur) — les préférences, elles, ne changent pas. */
  paused: boolean;
  /** Barres (dock, en-têtes) temporairement visibles après un mouvement de souris. */
  chromeVisible: boolean;
  wakeLock: WakeLockState;
  enter: (p?: KioskParams) => void;
  exit: () => void;
  setPrefs: (p: Partial<KioskPrefs>) => void;
  setPaused: (v: boolean) => void;
  setChromeVisible: (v: boolean) => void;
  setWakeLock: (v: WakeLockState) => void;
}

export const useKiosk = create<KioskStore>((set, get) => ({
  ...readPrefs(),
  active: false, paused: false, chromeVisible: false, wakeLock: 'idle',
  enter(p = {}) {
    const prefs = { cycle: p.cycle ?? get().cycle, intervalSec: p.intervalSec ?? get().intervalSec, lockOnCritical: get().lockOnCritical };
    writePrefs(prefs);
    set({ ...prefs, active: true, paused: false, chromeVisible: false });
  },
  exit: () => set({ active: false, paused: false, chromeVisible: false, wakeLock: 'idle' }),
  setPrefs(p) {
    const next = { cycle: get().cycle, intervalSec: get().intervalSec, lockOnCritical: get().lockOnCritical, ...p };
    next.intervalSec = clampInterval(next.intervalSec);
    writePrefs(next);
    set(next);
  },
  setPaused: (paused) => set({ paused }),
  setChromeVisible: (chromeVisible) => set({ chromeVisible }),
  setWakeLock: (wakeLock) => set({ wakeLock }),
}));
