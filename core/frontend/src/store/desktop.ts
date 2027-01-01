import { create } from 'zustand';
import type { Desktop, DesktopAccent, DisplayMode, MobileHeight, WidgetEntry } from '../types';

export const COLS = 12;
/** Rangées de grille par ancienne unité (~1 po) : granularité verticale 4× plus fine. */
export const ROW_SCALE = 4;
export const ROW_HEIGHT = 18;
export const ROW_GAP = 6;
/** Version de grille : absente = ancienne grille (rangées de 98 px), `2` = rangées fines. */
export const GRID_VERSION = 2;
export const MIN_H = 4;
export const DEFAULT_SIZE = { w: 4, h: 3 * ROW_SCALE };
export const MAX_WIDGETS = 60;
export const MAX_DESKTOPS = 8;
export const DEFAULT_INTERVAL_SEC = 8;
export const INTERVALS_SEC = [5, 8, 10, 15, 30] as const;
const ACTIVE_KEY = 'ologicos.desktop.active';

/** Hauteurs proposées en vue mobile, en rangées de grille. */
export const MOBILE_HEIGHT_ROWS: Record<MobileHeight, number> = { s: 10, m: 14, l: 20 };

/** Ordre de la colonne mobile : rang choisi, puis ordre de lecture de la grille (les widgets sans rang suivent). */
export function mobileSorted(widgets: readonly WidgetEntry[]): WidgetEntry[] {
  const rank = (w: WidgetEntry) => w.mobileOrder ?? Number.MAX_SAFE_INTEGER;
  return [...widgets].sort((a, b) => rank(a) - rank(b) || a.y - b.y || a.x - b.x);
}

interface LayoutItem { i: string; x: number; y: number; w: number; h: number }

export interface AddSpec {
  moduleId: string;
  mode: 'single' | 'aggregate';
  instanceId?: string;
  displayMode?: DisplayMode;
  targetInstanceId?: string;
  includedInstanceIds?: string[];
  carouselAutoPlay?: boolean;
  carouselIntervalSec?: number;
  focusOnAlert?: boolean;
  variant?: string;
  /** Taille initiale du modèle choisi (`h` en rangées de bureau) ; non enregistrée telle quelle. */
  size?: { w: number; h: number };
}

export type WidgetPatch = Partial<Pick<WidgetEntry, 'displayMode' | 'targetInstanceId' | 'carouselAutoPlay' | 'carouselIntervalSec' | 'includedInstanceIds' | 'focusOnAlert' | 'columns' | 'variant' | 'mode' | 'mobileHeight'>>;
export type DesktopPatch = Partial<{ name: string; icon: string; accentThemeOverride: DesktopAccent | null; visibility: 'private' | 'shared' }>;
/** Cible d'un changement de bureau : identifiant, index (0..7) ou déplacement relatif cyclique. */
export type SwitchTarget = { id: string } | { index: number } | { delta: number };

interface DesktopStore {
  desktops: Desktop[];
  activeId: string | null;
  /** Widgets du bureau actif (même référence que `desktops[i].widgets` : stable tant que rien ne change). */
  widgets: WidgetEntry[];
  editing: boolean;
  hydrated: boolean;
  /** Charge les bureaux du serveur ; le bureau actif mémorisé sur cet appareil est restauré s'il existe encore. */
  hydrate: (d: Desktop[]) => void;
  setEditing: (v: boolean) => void;
  add: (spec: AddSpec) => string | null;
  remove: (id: string) => void;
  /** Modifie la configuration d'affichage d'un widget (déclenche la sauvegarde automatique). */
  updateWidget: (id: string, patch: WidgetPatch) => void;
  /** Échange deux widgets dans la colonne mobile, sans toucher à la disposition du bureau. */
  swapMobileOrder: (a: string, b: string) => void;
  /** Applique une disposition issue de la grille ; retourne true si quelque chose a changé. */
  applyLayout: (items: readonly LayoutItem[]) => boolean;
  switchTo: (t: SwitchTarget) => void;
  /** Ajoute un bureau déjà créé côté serveur (null si la limite est atteinte). */
  addDesktop: (d: Desktop, activate?: boolean) => boolean;
  patchDesktop: (id: string, patch: DesktopPatch) => void;
  /** Retire un bureau ; le bureau actif bascule sur son voisin. Retourne l'id du bureau qui reprend la main. */
  removeDesktop: (id: string) => string | null;
  /** Applique un nouvel ordre (liste d'ids) ; ignoré si la liste ne correspond pas exactement aux bureaux. */
  reorder: (ids: string[]) => void;
  /** Enregistre la révision renvoyée par le serveur sans toucher au contenu (n'entraîne aucune nouvelle sauvegarde). */
  setRev: (id: string, rev: number) => void;
  reset: () => void;
}

let seq = 0;
const newId = () => `w${Date.now().toString(36)}${(seq++).toString(36)}`;

/** Anciens widgets (sans `displayMode`) : comportement inchangé = une instance ciblée. */
export function normalizeWidget(w: WidgetEntry): WidgetEntry {
  if (w.mode === 'aggregate' || w.displayMode) return w;
  return { ...w, displayMode: 'single', targetInstanceId: w.targetInstanceId ?? w.instanceId };
}

/** Anciens widgets (grille grossière) : convertit `y`/`h` vers la grille fine, une seule fois. */
export function migrateGrid(w: WidgetEntry): WidgetEntry {
  if (w.g === GRID_VERSION) return w;
  return { ...w, y: w.y * ROW_SCALE, h: w.h * ROW_SCALE, g: GRID_VERSION };
}

const readActive = () => { try { return localStorage.getItem(ACTIVE_KEY); } catch { return null; } };
const writeActive = (id: string | null) => { try { if (id) localStorage.setItem(ACTIVE_KEY, id); else localStorage.removeItem(ACTIVE_KEY); } catch { /* stockage indisponible */ } };

const view = (desktops: Desktop[], activeId: string | null) => ({ desktops, activeId, widgets: desktops.find((d) => d.id === activeId)?.widgets ?? EMPTY });
const EMPTY: WidgetEntry[] = [];
const sorted = (d: Desktop[]) => [...d].sort((a, b) => a.order - b.order);

/** Cible résolue en identifiant de bureau (null si hors limites ou inconnue). */
export function resolveTarget(desktops: Desktop[], activeId: string | null, t: SwitchTarget): string | null {
  const list = sorted(desktops);
  if ('id' in t) return list.some((d) => d.id === t.id) ? t.id : null;
  if ('index' in t) return list[t.index]?.id ?? null;
  if (!list.length) return null;
  const cur = Math.max(0, list.findIndex((d) => d.id === activeId));
  return list[(((cur + t.delta) % list.length) + list.length) % list.length]!.id;
}

export const useDesktop = create<DesktopStore>((set, get) => {
  /** Applique `fn` aux widgets du bureau actif ; ne crée un nouvel état que si `fn` renvoie un autre tableau. */
  const mutateActive = (fn: (w: WidgetEntry[]) => WidgetEntry[]) => {
    const { desktops, activeId } = get();
    const cur = desktops.find((d) => d.id === activeId);
    if (!cur) return;
    const next = fn(cur.widgets);
    if (next === cur.widgets) return;
    set(view(desktops.map((d) => (d.id === cur.id ? { ...d, widgets: next } : d)), activeId));
  };

  return {
    ...view([], null),
    editing: false,
    hydrated: false,
    hydrate(input) {
      const desktops = sorted(input).map((d) => ({ ...d, widgets: d.widgets.map((w) => migrateGrid(normalizeWidget(w))) }));
      const saved = readActive();
      const activeId = desktops.find((d) => d.id === saved)?.id ?? desktops[0]?.id ?? null;
      set({ ...view(desktops, activeId), hydrated: true });
    },
    setEditing: (editing) => set({ editing }),
    add(spec) {
      const { widgets, activeId } = get();
      if (!activeId || widgets.length >= MAX_WIDGETS) return null;
      const { size, ...rest } = spec;
      const id = newId();
      const y = widgets.reduce((m, w) => Math.max(m, w.y + w.h), 0);
      const entry: WidgetEntry = normalizeWidget({ id, ...rest, x: 0, y, ...(size ? { w: Math.min(size.w, COLS), h: size.h * ROW_SCALE } : DEFAULT_SIZE), g: GRID_VERSION });
      if (entry.mode === 'single') {
        entry.carouselAutoPlay ??= true;
        entry.carouselIntervalSec ??= DEFAULT_INTERVAL_SEC;
      }
      mutateActive((w) => [...w, entry]);
      return id;
    },
    remove: (id) => mutateActive((w) => w.filter((x) => x.id !== id)),
    updateWidget: (id, patch) => mutateActive((w) => w.map((x) => (x.id === id ? { ...x, ...patch } : x))),
    swapMobileOrder: (a, b) => mutateActive((ws) => {
      const ids = mobileSorted(ws).map((w) => w.id);
      const i = ids.indexOf(a), j = ids.indexOf(b);
      if (i < 0 || j < 0 || i === j) return ws;
      [ids[i], ids[j]] = [b, a];
      return ws.map((w) => ({ ...w, mobileOrder: ids.indexOf(w.id) }));
    }),
    applyLayout(items) {
      const byId = new Map(items.map((i) => [i.i, i]));
      let changed = false;
      mutateActive((ws) => {
        const next = ws.map((w) => {
          const l = byId.get(w.id);
          if (!l || (l.x === w.x && l.y === w.y && l.w === w.w && l.h === w.h)) return w;
          changed = true;
          return { ...w, x: l.x, y: l.y, w: l.w, h: l.h };
        });
        return changed ? next : ws;
      });
      return changed;
    },
    switchTo(t) {
      const { desktops, activeId } = get();
      const id = resolveTarget(desktops, activeId, t);
      if (!id || id === activeId) return;
      writeActive(id);
      set(view(desktops, id));
    },
    addDesktop(d, activate = true) {
      const { desktops, activeId } = get();
      if (desktops.length >= MAX_DESKTOPS || desktops.some((x) => x.id === d.id)) return false;
      const next = sorted([...desktops, { ...d, widgets: d.widgets.map((w) => migrateGrid(normalizeWidget(w))) }]);
      const active = activate ? d.id : activeId;
      if (activate) writeActive(d.id);
      set(view(next, active));
      return true;
    },
    patchDesktop: (id, patch) => {
      const { desktops, activeId } = get();
      set(view(desktops.map((d) => (d.id === id ? { ...d, ...patch } : d)), activeId));
    },
    removeDesktop(id) {
      const { desktops, activeId } = get();
      if (desktops.length <= 1 || !desktops.some((d) => d.id === id)) return null;
      const list = sorted(desktops);
      const idx = list.findIndex((d) => d.id === id);
      const rest = list.filter((d) => d.id !== id).map((d, order) => ({ ...d, order }));
      const heir = rest[Math.min(idx, rest.length - 1)]!.id;
      const active = activeId === id ? heir : activeId;
      writeActive(active);
      set(view(rest, active));
      return heir;
    },
    reorder(ids) {
      const { desktops, activeId } = get();
      const byId = new Map(desktops.map((d) => [d.id, d]));
      if (ids.length !== desktops.length || new Set(ids).size !== ids.length || !ids.every((i) => byId.has(i))) return;
      set(view(ids.map((i, order) => ({ ...byId.get(i)!, order })), activeId));
    },
    setRev: (id, rev) => {
      const { desktops, activeId } = get();
      set(view(desktops.map((d) => (d.id === id ? { ...d, rev } : d)), activeId));
    },
    reset: () => set({ ...view([], null), editing: false, hydrated: false }),
  };
});
