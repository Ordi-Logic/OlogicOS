import { act, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../auth/session';
import i18n from '../i18n';
import { Toasts } from '../shell/Toasts';
import { useNotifications } from '../store/notifications';
import { useAction } from './action';

const notices = () => useNotifications.getState().notices;
beforeEach(async () => { useNotifications.getState().reset(); await i18n.changeLanguage('fr'); });
afterEach(() => vi.useRealTimers());

describe('useAction', () => {
  it('sans `success` : expose le code d’erreur sans rien notifier', async () => {
    const h = renderHook(() => useAction());
    await act(async () => { await h.result.current.run(() => Promise.reject(new ApiError(403, 'FORBIDDEN'))); });
    expect(h.result.current.error).toBe('FORBIDDEN');
    expect(notices()).toEqual([]);
    act(() => h.result.current.reset());
    expect(h.result.current.error).toBeNull();
  });

  it('notifie la réussite et l’échec, sans jamais montrer le message brut', async () => {
    const h = renderHook(() => useAction());
    await act(async () => { await h.result.current.run(async () => 1, { success: true }); });
    await act(async () => { await h.result.current.run(() => Promise.reject(new Error('mot de passe=secret')), { success: 'Enregistré' }); });
    expect(notices().map((n) => [n.kind, n.message])).toEqual([['error', 'L’action a échoué (error)'], ['success', 'Action effectuée']]);
  });

  it('ignore un second clic pendant qu’une modification est en cours', async () => {
    let done: () => void = () => {};
    const fn = vi.fn(() => new Promise<void>((r) => { done = r; }));
    const h = renderHook(() => useAction());
    act(() => { void h.result.current.run(fn, { success: true }); void h.result.current.run(fn, { success: true }); });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(h.result.current.busy).toBe(true);
    await act(async () => { done(); });
    expect(h.result.current.busy).toBe(false);
  });

  it('les lectures parallèles restent permises', async () => {
    const fn = vi.fn(async () => 1);
    const h = renderHook(() => useAction());
    await act(async () => { await Promise.all([h.result.current.run(fn), h.result.current.run(fn)]); });
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('la notification de réussite s’efface seule, sans compter comme non lue', async () => {
    vi.useFakeTimers();
    render(<Toasts />);
    act(() => { useNotifications.getState().notify('success', 'Fait'); });
    expect(screen.getByTestId('notice-success')).toHaveTextContent('Fait');
    expect(useNotifications.getState().unread).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(screen.queryByTestId('notice-success')).toBeNull();
  });
});
