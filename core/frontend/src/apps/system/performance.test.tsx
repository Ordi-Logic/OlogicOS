import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setLanguage } from '../../i18n';
import { EngineTelemetry, LoadSimulator } from './PerformanceLive';

const apiFetch = vi.fn();
vi.mock('../../auth/session', async (orig) => ({ ...(await orig<object>()), apiFetch: (...a: unknown[]) => apiFetch(...a) }));

const point = { ts: 1, lagMs: { mean: 1, p50: 1, p99: 12.5, max: 20 }, heapUsedMB: 80, heapTotalMB: 120, rssMB: 210, cpuPct: 7.5 };
const perf = {
  node: { current: point, history: [point, point] },
  scheduler: { enabled: true, instances: 42, workers: { running: 4, max: 12 }, queue: { waiting: 3, queuedJobs: 2 }, skippedCycles: 5, breakers: { open: 1 },
    protocols: { ssh: { max: 4, running: 4, waiting: 2 } }, modules: [{ moduleId: 'ping-monitor', jobs: 10, avgDurationMs: 33 }] },
  simulation: null,
};
const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

beforeAll(() => setLanguage('fr'));
beforeEach(() => apiFetch.mockReset());

describe('Performance & Scalabilité', () => {
  it('affiche lag, mémoire, workers x/max, breakers et durée par module', async () => {
    apiFetch.mockResolvedValue(perf);
    wrap(<EngineTelemetry />);
    expect(await screen.findByText('12.5 ms')).toBeTruthy();
    expect(screen.getByText('80 / 120 MB')).toBeTruthy();
    expect(screen.getByText('4/12')).toBeTruthy();
    expect(screen.getByText('ping-monitor (10)')).toBeTruthy();
    expect(screen.getByText('33 ms')).toBeTruthy();
  });

  it('simulateur : lance N instances puis affiche le verdict', async () => {
    let state: unknown = { state: 'idle', result: null };
    apiFetch.mockImplementation(async (p: string, init?: { method?: string; json?: { instances: number } }) => {
      if (init?.method === 'POST') {
        expect(init.json).toEqual({ instances: 50, durationSec: 60 });
        state = { state: 'idle', result: { reason: 'completed', instances: 50, durationSec: 60, ticks: 100, throughputPerSec: 1.6, failures: 3, skippedCycles: 0, breakersOpened: 1, lagMs: { baselineP99: 10, p99Max: 22, p50Median: 12 }, cpuPct: 4, rssMB: { min: 200, max: 215 }, verdict: 'ok' } };
        return { runId: 'r' };
      }
      return state;
    });
    wrap(<LoadSimulator />);
    await userEvent.click(await screen.findByRole('button', { name: 'Lancer le test' }));
    await waitFor(() => expect(screen.getByText(/Aucune saturation/)).toBeTruthy(), { timeout: 8000 });
  }, 12000);
});
