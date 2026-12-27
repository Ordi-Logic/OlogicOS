import { create } from 'zustand';
import type { SystemEvent } from '../types';

const MAX_ITEMS = 50;
const MAX_TOASTS = 4;
export const TOAST_MS = 7000;

/** Résultat d'un clic de l'utilisateur : ni compteur de non lus, ni son, ni historique. */
export interface ActionNotice { id: number; kind: 'success' | 'error'; message: string }
let noticeId = 0;

interface NotificationsStore {
  notices: ActionNotice[];
  notify: (kind: ActionNotice['kind'], message: string) => void;
  dismissNotice: (id: number) => void;
  items: SystemEvent[];
  unread: number;
  toasts: SystemEvent[];
  push: (e: SystemEvent) => void;
  dismissToast: (id: string) => void;
  markAllRead: () => void;
  reset: () => void;
}

export const useNotifications = create<NotificationsStore>((set) => ({
  items: [], unread: 0, toasts: [], notices: [],
  notify: (kind, message) => set((s) => ({ notices: [{ id: ++noticeId, kind, message }, ...s.notices].slice(0, MAX_TOASTS) })),
  dismissNotice: (id) => set((s) => ({ notices: s.notices.filter((n) => n.id !== id) })),
  push: (e) => set((s) => {
    if (s.items.some((i) => i.id === e.id)) return s; // doublon (reconnexion)
    return { items: [e, ...s.items].slice(0, MAX_ITEMS), unread: s.unread + 1, toasts: [e, ...s.toasts].slice(0, MAX_TOASTS) };
  }),
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  markAllRead: () => set({ unread: 0 }),
  reset: () => set({ items: [], unread: 0, toasts: [], notices: [] }),
}));

/** Seules les alertes (warning et plus) deviennent des notifications. */
export const isAlert = (e: SystemEvent) => e.severity !== 'info';

const RANK: Record<string, number> = { info: 0, warning: 1, error: 2, critical: 3 };
export interface NotificationPrefs { inApp: boolean; sound: boolean; minSeverity: 'info' | 'warning' | 'error' | 'critical' }
export const DEFAULT_PREFS: NotificationPrefs = { inApp: true, sound: false, minSeverity: 'warning' };

/** Préférences personnelles (« Mon profil › Notifications ») : notifications actives et sévérité au moins égale au seuil. */
export const wantsNotification = (e: SystemEvent, prefs: NotificationPrefs = DEFAULT_PREFS) =>
  prefs.inApp && isAlert(e) && (RANK[e.severity] ?? 0) >= (RANK[prefs.minSeverity] ?? 1);

let audio: AudioContext | null = null;
/** Bip court (WebAudio, aucun fichier) ; silencieux si le navigateur bloque l'audio avant tout geste. */
export function playAlertSound(): void {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    audio ??= new Ctx();
    if (audio.state === 'suspended') void audio.resume();
    const osc = audio.createOscillator(); const gain = audio.createGain();
    osc.frequency.value = 880; gain.gain.setValueAtTime(0.0001, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.15, audio.currentTime + 0.02); gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + 0.35);
    osc.connect(gain).connect(audio.destination); osc.start(); osc.stop(audio.currentTime + 0.4);
  } catch { /* audio indisponible */ }
}
