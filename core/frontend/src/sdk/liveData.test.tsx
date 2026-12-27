import { act, render, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WindowActivityContext } from './activity';
import { useLiveData, useLiveInterval } from './liveData';
import { useConnection } from './socket';

const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
let shown = true;
const wrapper = ({ children }: { children: ReactNode }) => <WindowActivityContext.Provider value={shown}>{children}</WindowActivityContext.Provider>;
const hook = (fetcher: ((s: AbortSignal) => Promise<unknown>) | null, everyMs = 1000, timeoutMs?: number) =>
  renderHook(({ key }) => useLiveData(fetcher, { key, everyMs, timeoutMs }), { wrapper, initialProps: { key: 'a' } });

beforeEach(() => { vi.useFakeTimers(); shown = true; useConnection.setState({ connected: true, epoch: 0 }); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('useLiveData', () => {
  it('recharge à intervalle régulier', async () => {
    const f = vi.fn().mockResolvedValue(1);
    const h = hook(f);
    await tick(0);
    expect(h.result.current.data).toBe(1);
    await tick(2000);
    expect(f).toHaveBeenCalledTimes(3);
  });

  it('s’arrête quand la fenêtre est réduite et recharge au retour', async () => {
    const f = vi.fn().mockResolvedValue(1);
    const h = hook(f);
    await tick(0);
    shown = false; h.rerender({ key: 'a' });
    await tick(10_000);
    expect(f).toHaveBeenCalledTimes(1);
    shown = true; h.rerender({ key: 'a' });
    await tick(0);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('s’arrête quand l’onglet est caché', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const f = vi.fn().mockResolvedValue(1);
    hook(f);
    await tick(0);
    hidden.mockReturnValue(true);
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await tick(10_000);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('ne lance jamais deux requêtes à la fois, mais relance après une demande en cours de route', async () => {
    const done: ((v: number) => void)[] = [];
    const f = vi.fn(() => new Promise<number>((r) => done.push(r)));
    const h = hook(f);
    await tick(5000);
    expect(f).toHaveBeenCalledTimes(1);
    act(() => { void h.result.current.reload(); void h.result.current.reload(); });
    await act(async () => { done[0]!(1); });
    expect(f).toHaveBeenCalledTimes(2);
    await act(async () => { done[1]!(2); });
    expect(h.result.current.data).toBe(2);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('abandonne après le délai maximal et signale des données périmées', async () => {
    let signal: AbortSignal | undefined;
    const f = vi.fn().mockResolvedValueOnce(1).mockImplementation((s: AbortSignal) => { signal = s; return new Promise(() => {}); });
    const h = hook(f, 1000, 500);
    await tick(1000);
    await tick(500);
    expect(signal?.aborted).toBe(true);
    expect((h.result.current.error as Error).message).toBe('TIMEOUT');
    expect(h.result.current.data).toBe(1);
    expect(h.result.current.stale).toBe(true);
  });

  it('espace les essais après des échecs répétés', async () => {
    const f = vi.fn().mockRejectedValue(new Error('down'));
    hook(f);
    await tick(0);
    await tick(1000); // 2e essai au rythme normal
    await tick(1999);
    expect(f).toHaveBeenCalledTimes(2);
    await tick(1);
    expect(f).toHaveBeenCalledTimes(3);
  });

  it('recharge après une reconnexion, même sans intervalle', async () => {
    const f = vi.fn().mockResolvedValue(1);
    hook(f, 0);
    await tick(0);
    act(() => { useConnection.setState({ epoch: 1 }); });
    await tick(0);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('ne montre pas les données de la clé précédente et reste inactif sans fetcher', async () => {
    const f = vi.fn().mockResolvedValueOnce('A').mockImplementation(() => new Promise(() => {}));
    const h = hook(f);
    await tick(0);
    h.rerender({ key: 'b' });
    expect(h.result.current.data).toBeUndefined();
    const idle = hook(null);
    await tick(0);
    expect(idle.result.current.data).toBeUndefined();
  });

  it('interrompt la requête au démontage', async () => {
    let signal: AbortSignal | undefined;
    function Probe() { useLiveData((s) => { signal = s; return new Promise(() => {}); }, { key: 'x' }); return null; }
    const view = render(<Probe />);
    view.unmount();
    expect(signal?.aborted).toBe(true);
  });
});

describe('useLiveInterval', () => {
  it('se met en pause, reprend aussitôt et ne chevauche pas', async () => {
    let done: () => void = () => {};
    const f = vi.fn(() => new Promise<void>((r) => { done = r; }));
    const h = renderHook(() => useLiveInterval(f, 1000), { wrapper });
    await tick(3000);
    expect(f).toHaveBeenCalledTimes(1);
    await act(async () => { done(); });
    shown = false; h.rerender();
    await tick(5000);
    expect(f).toHaveBeenCalledTimes(1);
    shown = true; h.rerender();
    expect(f).toHaveBeenCalledTimes(2);
  });
});
