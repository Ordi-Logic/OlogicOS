import type { DisplayMode } from '../../types';

export type EffectiveMode = 'single' | 'stacked' | 'carousel';
export const DEFAULT_MIN_STACKED_HEIGHT = 3;
export const MAX_COLUMNS = 4;
export const MIN_COLUMN_PX = 240;
const COLUMN_GAP_PX = 12;

/** Colonnes d'un affichage multi-instances : `wanted` (absent = auto), borné par la largeur en pixels et le nombre d'instances. */
export function resolveColumns(o: { width: number; count: number; wanted?: number }): number {
  const fit = Math.floor((o.width + COLUMN_GAP_PX) / (MIN_COLUMN_PX + COLUMN_GAP_PX));
  return Math.max(1, Math.min(fit, o.wanted ?? MAX_COLUMNS, MAX_COLUMNS, o.count));
}

/**
 * Mode réellement affiché. `h` = hauteur du widget en unités de grille.
 * `auto` : liste si le widget est assez haut (≥ minStackedHeight ET ≥ 1 unité par rangée de `columns` instances), sinon carrousel.
 */
export function resolveDisplayMode(o: { displayMode: DisplayMode; count: number; h: number; minStackedHeight?: number; columns?: number }): EffectiveMode {
  if (o.count <= 1 || o.displayMode === 'single') return 'single';
  if (o.displayMode === 'stacked' || o.displayMode === 'carousel') return o.displayMode;
  const min = Math.max(1, o.minStackedHeight ?? DEFAULT_MIN_STACKED_HEIGHT);
  return o.h >= Math.max(min, Math.ceil(o.count / (o.columns ?? 1))) ? 'stacked' : 'carousel';
}
