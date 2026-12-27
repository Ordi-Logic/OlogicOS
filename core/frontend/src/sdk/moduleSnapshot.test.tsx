import { act, render, renderHook, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StaleIndicator, StaleZone } from '../components/StaleZone';
import '../i18n';
import type { SystemEvent } from '../types';
import { WindowActivityContext } from './activity';
import { useModuleSnapshot } from './moduleSnapshot';
import { useConnection } from './socket';

const events = vi.hoisted(() => ({ emit: (_e: unknown): void => {} }));
vi.mock('./socket', async (original) => ({
  ...(await original<typeof import('./socket')>()),
  useModuleEvents: (_m: string, _i: string | undefined, handler: (e: unknown) => void) => { events.emit = handler; },
}));
const emit = (type = 'demo.metrics') => act(async () => { events.emit({ type, moduleId: 'demo' } as SystemEvent); });
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

let shown = true;
const wrapper = ({ children }: { children: ReactNode }) => <WindowActivityContext.Provider value={shown}>{children}</WindowActivityContext.Provider>;
const hook = (fetch: (s: AbortSignal) => Promise<string>) => renderHook(
  ({ instanceId }) => useModuleSnapshot({ moduleId: 'demo', instanceId, fetch, events: 'demo.metrics' }),
  { wrapper, initialProps: { instanceId: 'a' as string | undefined } },
);
const deferred = () => {
  const done: ((v: string) => void)[] = [];
  const fetch = vi.fn((_s: AbortSignal) => new Promise<string>((r) => done.push(r)));
  return { fetch, done };
};

beforeEach(() => { vi.useFakeTimers(); shown = true; useConnection.setState({ connected: true, epoch: 0 }); });
afterEach(() => { vi.useRealTimers(); });

describe('useModuleSnapshot', () => {
  it('ignore la réponse tardive de l’instance précédente', async () => {
    const { fetch, done } = deferred();
    const h = hook(fetch);
    h.rerender({ instanceId: 'b' });
    await act(async () => { done[1]!('b'); });
    await act(async () => { done[0]!('a'); });
    expect(h.result.current.data).toBe('b');
  });

  it('recharge sur les événements retenus, pas plus d’une fois par fenêtre', async () => {
    const fetch = vi.fn().mockResolvedValue('x');
    hook(fetch);
    await tick(0);
    await emit();
    expect(fetch).toHaveBeenCalledTimes(1);
    await tick(2000);
    await emit('demo.autre');
    expect(fetch).toHaveBeenCalledTimes(1);
    await emit();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('ne charge rien hors écran et rattrape l’événement au retour', async () => {
    const fetch = vi.fn().mockResolvedValue('x');
    const h = hook(fetch);
    await tick(0);
    shown = false; h.rerender({ instanceId: 'a' });
    await tick(5000);
    await emit();
    expect(fetch).toHaveBeenCalledTimes(1);
    shown = true; h.rerender({ instanceId: 'a' });
    await tick(0);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('recharge après une reconnexion', async () => {
    const fetch = vi.fn().mockResolvedValue('x');
    hook(fetch);
    await tick(0);
    await act(async () => { useConnection.setState({ epoch: 1 }); });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('une réponse plus ancienne n’écrase pas la donnée remplacée par une action', async () => {
    const { fetch, done } = deferred();
    const h = hook(fetch);
    act(() => { h.result.current.mutate(() => 'action'); });
    await act(async () => { done[0]!('ancien'); });
    expect(h.result.current.data).toBe('action');
  });

  it('alimente le badge de la zone hôte puis le retire', async () => {
    const fetch = vi.fn().mockResolvedValue('x');
    function Probe() {
      const { reload } = useModuleSnapshot({ moduleId: 'demo', instanceId: 'a', fetch });
      return <button onClick={() => void reload()}>go</button>;
    }
    render(<StaleZone><StaleIndicator /><Probe /></StaleZone>);
    await tick(0);
    expect(screen.queryByTestId('stale-badge')).toBeNull();
    fetch.mockRejectedValueOnce(new Error('down'));
    await act(async () => { screen.getByText('go').click(); });
    expect(screen.getByTestId('stale-badge')).toBeTruthy();
    await act(async () => { screen.getByText('go').click(); });
    expect(screen.queryByTestId('stale-badge')).toBeNull();
  });
});
