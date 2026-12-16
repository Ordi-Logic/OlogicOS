import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { resolveColumns, resolveDisplayMode } from './resolveMode';
import { useCarousel } from './useCarousel';
import { normalizeWidget, useDesktop } from '../../store/desktop';
import { desk } from '../../store/testing';

describe('resolveDisplayMode', () => {
  const base = { displayMode: 'auto' as const, count: 3, h: 3 };
  it.each([
    [{ ...base, count: 1 }, 'single'],
    [{ ...base, count: 0 }, 'single'],
    [{ ...base, displayMode: 'single' as const }, 'single'],
    [{ ...base, displayMode: 'carousel' as const, h: 8 }, 'carousel'],
    [{ ...base, displayMode: 'stacked' as const, h: 1 }, 'stacked'],
    [base, 'stacked'], // h ≥ 3 et ≥ 1 unité par instance
    [{ ...base, h: 2 }, 'carousel'], // widget compact
    [{ ...base, count: 4 }, 'carousel'], // pas assez de place pour 4 lignes
    [{ ...base, count: 2, h: 2, minStackedHeight: 2 }, 'stacked'],
    [{ ...base, count: 2, h: 3, minStackedHeight: 4 }, 'carousel'],
  ])('%j → %s', (input, expected) => expect(resolveDisplayMode(input)).toBe(expected));
});

describe('resolveColumns', () => {
  it.each([
    [{ width: 0, count: 6 }, 1], // largeur inconnue
    [{ width: 400, count: 6 }, 1],
    [{ width: 520, count: 6 }, 2],
    [{ width: 800, count: 6 }, 3],
    [{ width: 2000, count: 6 }, 4], // plafond
    [{ width: 2000, count: 2 }, 2], // jamais plus de colonnes que d'instances
    [{ width: 2000, count: 6, wanted: 2 }, 2],
    [{ width: 400, count: 6, wanted: 3 }, 1], // la largeur prime sur le choix
  ])('%j → %i', (input, expected) => expect(resolveColumns(input)).toBe(expected));

  it('auto : la hauteur requise se compte en rangées', () => {
    expect(resolveDisplayMode({ displayMode: 'auto', count: 6, h: 3 })).toBe('carousel');
    expect(resolveDisplayMode({ displayMode: 'auto', count: 6, h: 3, columns: 2 })).toBe('stacked');
  });
});

describe('useCarousel', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('défile automatiquement, boucle, et repart d\'un intervalle plein après une action manuelle', () => {
    const { result } = renderHook(() => useCarousel({ count: 3, autoPlay: true, intervalSec: 5 }));
    expect(result.current.index).toBe(0);
    act(() => { vi.advanceTimersByTime(5000); });
    expect(result.current.index).toBe(1);
    act(() => { vi.advanceTimersByTime(4000); result.current.next(); });
    expect(result.current.index).toBe(2);
    act(() => { vi.advanceTimersByTime(4000); });
    expect(result.current.index).toBe(2); // minuteur relancé
    act(() => { vi.advanceTimersByTime(1000); });
    expect(result.current.index).toBe(0); // boucle
    act(() => result.current.prev());
    expect(result.current.index).toBe(2);
  });

  it('pause au survol, après interaction (hold) et si autoPlay est coupé', () => {
    const { result, rerender } = renderHook((p: { autoPlay: boolean }) => useCarousel({ count: 3, intervalSec: 5, ...p }), { initialProps: { autoPlay: true } });
    act(() => result.current.hoverProps.onMouseEnter());
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(result.current.index).toBe(0);
    act(() => result.current.hoverProps.onMouseLeave());
    act(() => { vi.advanceTimersByTime(5000); });
    expect(result.current.index).toBe(1);
    act(() => result.current.hold());
    act(() => { vi.advanceTimersByTime(9000); });
    expect(result.current.index).toBe(1);
    act(() => { vi.advanceTimersByTime(1000); }); // fin du hold
    act(() => { vi.advanceTimersByTime(5000); }); // puis un intervalle plein
    expect(result.current.index).toBe(2);
    rerender({ autoPlay: false });
    act(() => { vi.advanceTimersByTime(30_000); });
    expect(result.current.index).toBe(2);
    expect(result.current.running).toBe(false);
  });

  it('reste borné quand le nombre d\'instances diminue', () => {
    const { result, rerender } = renderHook((p: { count: number }) => useCarousel({ autoPlay: false, intervalSec: 5, ...p }), { initialProps: { count: 4 } });
    act(() => result.current.goTo(3));
    rerender({ count: 2 });
    expect(result.current.index).toBe(1);
  });
});

describe('store du bureau : multi-instances', () => {
  beforeEach(() => useDesktop.getState().reset());
  const legacy = { id: 'a', moduleId: 'm', mode: 'single' as const, instanceId: 'i1', x: 0, y: 0, w: 4, h: 3 };

  it('migre un ancien widget en « single » sur son instance, sans toucher à l\'agrégé', () => {
    expect(normalizeWidget(legacy)).toMatchObject({ displayMode: 'single', targetInstanceId: 'i1' });
    const agg = { ...legacy, mode: 'aggregate' as const, instanceId: undefined };
    expect(normalizeWidget(agg)).toBe(agg);
    useDesktop.getState().hydrate([desk([legacy])]);
    expect(useDesktop.getState().widgets[0]).toMatchObject({ displayMode: 'single', targetInstanceId: 'i1' });
  });

  it('add : valeurs par défaut auto / auto-play / 8 s ; updateWidget modifie un seul widget', () => {
    useDesktop.getState().hydrate([desk()]);
    const a = useDesktop.getState().add({ moduleId: 'm', mode: 'single', displayMode: 'auto' })!;
    const b = useDesktop.getState().add({ moduleId: 'm', mode: 'single', displayMode: 'auto' })!;
    expect(useDesktop.getState().widgets[0]).toMatchObject({ displayMode: 'auto', carouselAutoPlay: true, carouselIntervalSec: 8 });
    useDesktop.getState().updateWidget(a, { displayMode: 'carousel', carouselIntervalSec: 15, carouselAutoPlay: false });
    const [wa, wb] = useDesktop.getState().widgets;
    expect(wa).toMatchObject({ displayMode: 'carousel', carouselIntervalSec: 15, carouselAutoPlay: false });
    expect(wb!.id).toBe(b);
    expect(wb).toMatchObject({ displayMode: 'auto', carouselIntervalSec: 8 });
  });
});
