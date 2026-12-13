import type { Desktop, WidgetEntry } from '../types';

/** Fabrique un bureau de test (tests unitaires uniquement). */
export const desk = (widgets: WidgetEntry[] = [], over: Partial<Desktop> = {}): Desktop => ({
  id: 'd1', name: 'Principal', icon: 'monitor', order: 0, widgets, accentThemeOverride: null, rev: 0, ...over,
});
