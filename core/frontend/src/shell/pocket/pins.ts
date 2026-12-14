import { create } from 'zustand';

const KEY = 'ologicos.pocket.pins';

/** `null` = jamais configuré : toutes les actions déclarées sont affichées. */
function read(): string[] | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : null;
  } catch { return null; }
}

interface PinsStore { pins: string[] | null; toggle: (key: string, all: string[]) => void }

/** Actions rapides épinglées (préférence de l'appareil). */
export const usePins = create<PinsStore>((set, get) => ({
  pins: read(),
  toggle: (key, all) => {
    const cur = get().pins ?? all;
    const next = cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key];
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* stockage indisponible */ }
    set({ pins: next });
  },
}));
