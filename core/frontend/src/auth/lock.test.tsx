import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import '../i18n';
import { lockSession, useAuth } from './session';
import { idleDelayMin, resetIdleCheck, useIdleLock, ACTIVITY_KEY } from './useIdleLock';
import { LockScreen } from './LockScreen';
import { useKiosk } from '../store/kiosk';
import { exitKiosk } from '../shell/kiosk/KioskOverlay';
import type { User } from '../types';

const user = (over: Partial<User> = {}): User => ({ id: 'u1', email: 'a@b.c', role: 'admin', locale: 'fr', theme: 'ologicos-dark', customTheme: null, desktopLayout: [], autoLock: { delayMin: 1, action: 'lock' }, ...over });
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let calls: { url: string; body: unknown }[] = [];

beforeEach(() => {
  localStorage.clear(); resetIdleCheck(); calls = [];
  useKiosk.setState({ active: false });
  useAuth.setState({ user: user(), status: 'authed', lock: null, askUnlock: false });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => { calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null }); return reply({ lock: null }); }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('délai effectif', () => {
  it('le plus court entre la préférence et le maximum administrateur', () => {
    expect(idleDelayMin(0, 0)).toBe(0);
    expect(idleDelayMin(10, 0)).toBe(10);
    expect(idleDelayMin(0, 15)).toBe(15);
    expect(idleDelayMin(30, 15)).toBe(15);
    expect(idleDelayMin(5, 15)).toBe(5);
  });
});

describe('verrouillage après inactivité', () => {
  it('verrouille après le délai ; toute activité le repousse', async () => {
    vi.useFakeTimers();
    renderHook(() => useIdleLock(false));
    await act(async () => { await vi.advanceTimersByTimeAsync(50_000); });
    act(() => { fireEvent.keyDown(window, { key: 'a' }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(50_000); });
    expect(useAuth.getState().lock).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(useAuth.getState().lock).toBe('screen');
    expect(calls[0]).toEqual({ url: '/api/auth/lock', body: { mode: 'screen' } });
  });

  it('action Kiosque : affichage Kiosque puis verrou', async () => {
    vi.useFakeTimers();
    useAuth.setState({ user: user({ autoLock: { delayMin: 1, action: 'kiosk' } }) });
    renderHook(() => useIdleLock(false));
    await act(async () => { await vi.advanceTimersByTimeAsync(65_000); });
    expect(useKiosk.getState().active).toBe(true);
    expect(useAuth.getState().lock).toBe('kiosk');
  });

  it('désactivé à 0 ; inactivité antérieure prise en compte à la réouverture, pour la même session seulement', async () => {
    useAuth.setState({ user: user({ autoLock: { delayMin: 0, action: 'lock' } }) });
    renderHook(() => useIdleLock(false)).unmount();
    expect(useAuth.getState().lock).toBeNull();

    useAuth.setState({ user: user() });
    localStorage.setItem(ACTIVITY_KEY, JSON.stringify({ sid: 'autre', t: 0 }));
    renderHook(() => useIdleLock(false)).unmount();
    expect(useAuth.getState().lock).toBeNull();

    resetIdleCheck();
    localStorage.setItem(ACTIVITY_KEY, JSON.stringify({ sid: 'u1', t: 0 }));
    await act(async () => { renderHook(() => useIdleLock(false)); });
    expect(useAuth.getState().lock).toBe('screen');
  });
});

describe('déverrouillage', () => {
  it('quitter un Kiosque verrouillé demande le mot de passe au lieu de sortir', () => {
    useKiosk.getState().enter();
    useAuth.setState({ lock: 'kiosk' });
    exitKiosk();
    expect(useKiosk.getState().active).toBe(true);
    expect(useAuth.getState().askUnlock).toBe(true);
  });

  it('un verrou refusé par le serveur laisse l’écran masqué', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply({ error: 'x' }, 500)));
    await expect(lockSession('screen')).rejects.toThrow();
    expect(useAuth.getState().lock).toBe('screen');
  });

  it('mauvais mot de passe : message et verrou conservé ; bon mot de passe : levé', async () => {
    useAuth.setState({ lock: 'screen' });
    vi.stubGlobal('fetch', vi.fn(async () => reply({ error: 'invalid_password', attemptsLeft: 4 }, 403)));
    render(<LockScreen />);
    const submit = async (value: string) => {
      fireEvent.change(screen.getByTestId('lock-password'), { target: { value } });
      await act(async () => { fireEvent.click(screen.getByTestId('lock-submit')); });
    };
    await submit('nope');
    expect(screen.getByRole('alert').textContent).toContain('4');
    expect(useAuth.getState().lock).toBe('screen');
    vi.stubGlobal('fetch', vi.fn(async () => reply({ lock: null })));
    await submit('ok');
    expect(useAuth.getState().lock).toBeNull();
  });
});
