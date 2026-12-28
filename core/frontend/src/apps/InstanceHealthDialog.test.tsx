import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { InstanceHealthDialog } from './InstanceHealthDialog';
import type { Instance } from '../types';

const api = vi.hoisted(() => vi.fn());
vi.mock('../auth/session', async (orig) => ({ ...(await orig<typeof import('../auth/session')>()), apiFetch: api }));

const inst: Instance = { id: 'i1', moduleId: 'm', name: 'srv', enabled: true, config: {}, status: 'down', lastSeenAt: null, tags: [], createdAt: '', updatedAt: '' };
const serve = (job: object) => api.mockImplementation(async (path: string) => (path.endsWith('/run') ? { status: 'ok', error: null } : [{ id: 'j1', jobId: 'poll', enabled: true, consecutiveFailures: 3, ...job }]));
const open = (canRetry = true, instance = inst) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <InstanceHealthDialog instance={instance} canRetry={canRetry} onClose={() => {}} />
  </QueryClientProvider>,
);

beforeEach(() => { api.mockReset(); });

describe('diagnostic d\'instance', () => {
  it('traduit un code connu et relance la vérification', async () => {
    serve({ lastError: 'TIMEOUT' });
    open();
    expect(await screen.findByText('Timed out')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry now' }));
    await waitFor(() => expect(api).toHaveBeenCalledWith('/api/jobs/j1/run', { method: 'POST' }));
  });

  it('signale l\'absence de raison, sans bouton pour un lecteur', async () => {
    serve({ lastError: null });
    open(false);
    expect(await screen.findByText('Target unreachable, no reason given')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry now' })).toBeNull();
  });

  it('ne propose pas de relance pour une instance désactivée', async () => {
    serve({ lastError: 'connect ECONNREFUSED' });
    open(true, { ...inst, enabled: false });
    expect(await screen.findByText('connect ECONNREFUSED')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry now' })).toBeNull();
  });
});
