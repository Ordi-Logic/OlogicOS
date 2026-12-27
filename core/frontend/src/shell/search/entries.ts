import type { CoreApp } from '../../apps';

/** Comparaison insensible à la casse et aux accents. */
export const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export const canSeeApp = (app: CoreApp, role: string | undefined) => (!app.adminOnly || role === 'admin') && (!app.roles || (!!role && app.roles.includes(role)));

export type SearchKind = 'instance' | 'module' | 'app' | 'action';
export interface SearchEntry {
  id: string; kind: SearchKind; label: string; detail: string; icon: string;
  /** Texte cherchable en plus du libellé. */
  keywords: string;
  run: () => void;
}

/** Tous les mots doivent correspondre ; le libellé qui commence par la saisie passe devant. */
export function searchEntries(entries: SearchEntry[], query: string, limit = 30): SearchEntry[] {
  const q = norm(query.trim());
  // Sans saisie : la navigation seulement, les actions se cherchent.
  if (!q) return entries.filter((e) => e.kind !== 'action').slice(0, limit);
  const words = q.split(/\s+/);
  const rank = (label: string) => (label.startsWith(q) ? 0 : label.includes(q) ? 1 : 2);
  return entries
    .map((e) => ({ e, label: norm(e.label), all: norm(`${e.label} ${e.detail} ${e.keywords}`) }))
    .filter((x) => words.every((w) => x.all.includes(w)))
    .sort((a, b) => rank(a.label) - rank(b.label))
    .slice(0, limit)
    .map((x) => x.e);
}
