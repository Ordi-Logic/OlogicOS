import { useSyncExternalStore } from 'react';

const KEY = 'ologicos.it-tools.favorites';
const DEFAULTS = ['cidr', 'password', 'dns', 'data-format', 'jwt', 'timestamp'];
const listeners = new Set<() => void>();
let cache: string[] | null = null;

function read(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
  } catch { /* stockage illisible ou indisponible */ }
  return DEFAULTS;
}
const get = () => (cache ??= read());
function subscribe(fn: () => void) {
  listeners.add(fn);
  const onStorage = (e: StorageEvent) => { if (e.key === KEY) { cache = null; fn(); } };
  window.addEventListener('storage', onStorage);
  return () => { listeners.delete(fn); window.removeEventListener('storage', onStorage); };
}
export function toggleFavorite(id: string): void {
  cache = get().includes(id) ? get().filter((x) => x !== id) : [...get(), id];
  try { localStorage.setItem(KEY, JSON.stringify(cache)); } catch { /* favoris en mémoire seulement */ }
  listeners.forEach((fn) => fn());
}
export const useFavorites = (): string[] => useSyncExternalStore(subscribe, get);
