import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { useAuth } from '../auth/session';
import { useConnection } from '../sdk/socket';
import { OfflineBanner } from './OfflineBanner';
import { UpdateBanner } from './UpdateBanner';
import { checkBuild, recoverFromMissingChunk, resetBuild, useBuild } from './version';

const api = vi.hoisted(() => vi.fn());
vi.mock('../auth/session', async (orig) => ({ ...(await orig<typeof import('../auth/session')>()), apiFetch: api }));

const serve = (n: string) => api.mockResolvedValue({ assets: [`/assets/index-${n}.js`] });

beforeEach(() => {
  const script = document.createElement('script');
  script.type = 'module';
  script.setAttribute('src', '/assets/index-old.js');
  document.head.append(script);
  resetBuild();
  sessionStorage.clear();
  api.mockReset();
});
afterEach(() => {
  document.head.querySelectorAll('script').forEach((s) => s.remove());
  useAuth.setState({ status: 'loading', lock: null });
  useConnection.setState({ connected: false, epoch: 0 });
  vi.useRealTimers();
});

describe('détection de build', () => {
  it('ne signale que le changement de build, jamais un serveur injoignable', async () => {
    serve('old');
    expect(await checkBuild()).toBe(false);
    api.mockRejectedValue(new Error('réseau'));
    expect(await checkBuild()).toBe(false);
    serve('new');
    expect(await checkBuild()).toBe(true);
    expect(useBuild.getState().latest).toBe('/assets/index-new.js');
  });

  it('recharge une seule fois par build pour un fragment introuvable', async () => {
    const reload = vi.fn();
    serve('old');
    await recoverFromMissingChunk(reload);
    api.mockRejectedValue(new Error('réseau'));
    await recoverFromMissingChunk(reload);
    expect(reload).not.toHaveBeenCalled();
    serve('new');
    await recoverFromMissingChunk(reload);
    await recoverFromMissingChunk(reload);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('bannières', () => {
  it('propose de recharger dès qu\'un nouveau build est servi', async () => {
    useAuth.setState({ status: 'authed', lock: null });
    serve('new');
    render(<UpdateBanner />);
    expect(await screen.findByTestId('update-banner')).toBeTruthy();
  });

  it('ne signale le serveur injoignable qu\'après le délai de grâce', () => {
    vi.useFakeTimers();
    useAuth.setState({ status: 'authed' });
    useConnection.setState({ connected: true });
    render(<OfflineBanner />);
    act(() => useConnection.setState({ connected: false }));
    act(() => { vi.advanceTimersByTime(2000); });
    expect(screen.queryByTestId('offline-banner')).toBeNull();
    act(() => { vi.advanceTimersByTime(1500); });
    expect(screen.getByTestId('offline-banner')).toBeTruthy();
    act(() => useConnection.setState({ connected: true }));
    expect(screen.queryByTestId('offline-banner')).toBeNull();
  });
});
