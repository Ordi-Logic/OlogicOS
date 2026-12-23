import { apiFetch, ApiError, useAuth } from '../auth/session';
import i18n from '../i18n';
import { useDesktop, MAX_DESKTOPS } from './desktop';
import { useNotifications } from './notifications';
import { useWindows } from './windows';
import type { Desktop, DesktopAccent } from '../types';

/** Persistance des bureaux virtuels (`/api/desktops`) : sauvegarde automatique par bureau, opérations structurelles immédiates. */
const DEBOUNCE_MS = 800;
const signature = (d: Pick<Desktop, 'name' | 'icon' | 'accentThemeOverride' | 'widgets' | 'visibility'>) => JSON.stringify([d.name, d.icon, d.accentThemeOverride, d.widgets, d.visibility ?? 'private']);

/** Dernier contenu connu du serveur, par bureau (évite de réécrire ce qui vient d'être chargé). */
const saved = new Map<string, string>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const chains = new Map<string, Promise<void>>();

function notify(key: string, severity: 'warning' = 'warning') {
  useNotifications.getState().push({
    id: `desktops-${Date.now()}`, ts: new Date().toISOString(), type: 'ui.desktops.error', severity,
    moduleId: null, instanceId: null, payload: { message: i18n.t(key) },
  });
}

function remember(list: Desktop[]) {
  saved.clear();
  for (const d of list) saved.set(d.id, signature(d));
}

/** Charge les bureaux de l'utilisateur (créés/migrés par le serveur au premier accès). */
export async function loadDesktops(): Promise<void> {
  const list = await apiFetch<Desktop[]>('/api/desktops');
  remember(list);
  useDesktop.getState().hydrate(list);
}

async function flush(id: string): Promise<void> {
  const d = useDesktop.getState().desktops.find((x) => x.id === id);
  // Session verrouillée : le serveur refuserait ; repris au déverrouillage.
  if (!d || saved.get(id) === signature(d) || useAuth.getState().lock) return;
  const sig = signature(d);
  try {
    const res = await apiFetch<Desktop>(`/api/desktops/${encodeURIComponent(id)}`, {
      method: 'PUT', json: { rev: d.rev, name: d.name, icon: d.icon, accentThemeOverride: d.accentThemeOverride, widgets: d.widgets, visibility: d.visibility ?? 'private' },
    });
    saved.set(id, sig);
    useDesktop.getState().setRev(id, res.rev);
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) {
      // Modifié depuis un autre appareil/onglet : le serveur fait foi, on recharge.
      notify('desktops.conflict');
      await loadDesktops().catch(() => undefined);
    } else if (e instanceof ApiError && e.status === 404) {
      await loadDesktops().catch(() => undefined);
    } else {
      console.warn('[desktops] sauvegarde impossible', e);
      notify('desktops.saveError');
    }
  }
}

function schedule(id: string) {
  clearTimeout(timers.get(id));
  timers.set(id, setTimeout(() => {
    timers.delete(id);
    // Sauvegardes d'un même bureau sérialisées : la révision (`rev`) est relue à chaque envoi.
    chains.set(id, (chains.get(id) ?? Promise.resolve()).then(() => flush(id)));
  }, DEBOUNCE_MS));
}

/** Après un déverrouillage : enregistre les bureaux restés modifiés. */
export function resumeDesktopAutosave() {
  for (const d of useDesktop.getState().desktops) if (saved.has(d.id) && saved.get(d.id) !== signature(d)) schedule(d.id);
}

/** À la déconnexion : aucun état du compte précédent ne doit survivre. */
export function clearDesktopSync() {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear(); chains.clear(); saved.clear();
}

/** Démarre la sauvegarde automatique ; retourne la fonction d'arrêt. */
export function startDesktopAutosave(): () => void {
  const unsub = useDesktop.subscribe((s, prev) => {
    if (!s.hydrated || s.desktops === prev.desktops) return;
    const before = new Map(prev.desktops.map((d) => [d.id, d]));
    for (const d of s.desktops) {
      const p = before.get(d.id);
      const changed = !p || p.widgets !== d.widgets || p.name !== d.name || p.icon !== d.icon || p.accentThemeOverride !== d.accentThemeOverride || p.visibility !== d.visibility;
      if (changed && saved.has(d.id) && saved.get(d.id) !== signature(d)) schedule(d.id);
    }
  });
  return () => { unsub(); clearDesktopSync(); };
}

export async function createDesktop(name: string, icon = 'grid', accent: DesktopAccent | null = null): Promise<string | null> {
  if (useDesktop.getState().desktops.length >= MAX_DESKTOPS) return null;
  try {
    const d = await apiFetch<Desktop>('/api/desktops', { method: 'POST', json: { name, icon, accentThemeOverride: accent } });
    saved.set(d.id, signature(d));
    useDesktop.getState().addDesktop(d, true);
    return d.id;
  } catch (e) {
    notify(e instanceof ApiError && e.status === 409 ? 'desktops.limitReached' : 'desktops.saveError');
    return null;
  }
}

/** Copie un bureau partagé par un autre utilisateur dans ses propres bureaux (privé, widgets filtrés par le serveur). */
export async function duplicateDesktop(id: string): Promise<string | null> {
  if (useDesktop.getState().desktops.length >= MAX_DESKTOPS) { notify('desktops.limitReached'); return null; }
  try {
    const d = await apiFetch<Desktop>(`/api/desktops/${encodeURIComponent(id)}/duplicate`, { method: 'POST' });
    saved.set(d.id, signature(d));
    useDesktop.getState().addDesktop(d, true);
    return d.id;
  } catch (e) {
    notify(e instanceof ApiError && e.status === 409 ? 'desktops.limitReached' : 'desktops.saveError');
    return null;
  }
}

export async function deleteDesktop(id: string): Promise<void> {
  const heir = useDesktop.getState().removeDesktop(id);
  if (!heir) return;
  useWindows.getState().reassignDesktop(id, heir);
  saved.delete(id);
  clearTimeout(timers.get(id));
  try {
    await apiFetch(`/api/desktops/${encodeURIComponent(id)}`, { method: 'DELETE' });
  } catch (e) {
    console.warn('[desktops] suppression impossible', e);
    notify('desktops.saveError');
    await loadDesktops().catch(() => undefined);
  }
}

export async function reorderDesktops(ids: string[]): Promise<void> {
  useDesktop.getState().reorder(ids);
  try {
    await apiFetch('/api/desktops/order', { method: 'PUT', json: { ids } });
  } catch (e) {
    console.warn('[desktops] réorganisation impossible', e);
    notify('desktops.saveError');
    await loadDesktops().catch(() => undefined);
  }
}
