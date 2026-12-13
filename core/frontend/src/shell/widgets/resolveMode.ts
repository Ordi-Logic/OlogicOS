import type { DisplayMode } from '../../types';

export type EffectiveMode = 'single' | 'stacked' | 'carousel';
export const DEFAULT_MIN_STACKED_HEIGHT = 3;

/**
 * Mode réellement affiché. `h` = hauteur du widget en unités de grille.
 * `auto` : liste si le widget est assez haut (≥ minStackedHeight ET ≥ 1 unité par instance), sinon carrousel.
 */
export function resolveDisplayMode(o: { displayMode: DisplayMode; count: number; h: number; minStackedHeight?: number }): EffectiveMode {
  if (o.count <= 1 || o.displayMode === 'single') return 'single';
  if (o.displayMode === 'stacked' || o.displayMode === 'carousel') return o.displayMode;
  const min = Math.max(1, o.minStackedHeight ?? DEFAULT_MIN_STACKED_HEIGHT);
  return o.h >= Math.max(min, o.count) ? 'stacked' : 'carousel';
}
