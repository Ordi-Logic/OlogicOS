import { create } from 'zustand';
import type { SystemEvent } from '../types';

const MAX_ITEMS = 50;
const MAX_TOASTS = 4;
export const TOAST_MS = 7000;

interface NotificationsStore {
  items: SystemEvent[];
  unread: number;
  toasts: SystemEvent[];
  push: (e: SystemEvent) => void;
  dismissToast: (id: string) => void;
  markAllRead: () => void;
  reset: () => void;
}

export const useNotifications = create<NotificationsStore>((set) => ({
  items: [], unread: 0, toasts: [],
  push: (e) => set((s) => {
    if (s.items.some((i) => i.id === e.id)) return s; // doublon (reconnexion)
    return { items: [e, ...s.items].slice(0, MAX_ITEMS), unread: s.unread + 1, toasts: [e, ...s.toasts].slice(0, MAX_TOASTS) };
  }),
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  markAllRead: () => set({ unread: 0 }),
  reset: () => set({ items: [], unread: 0, toasts: [] }),
}));

/** Seules les alertes (warning et plus) deviennent des notifications. */
export const isAlert = (e: SystemEvent) => e.severity !== 'info';
