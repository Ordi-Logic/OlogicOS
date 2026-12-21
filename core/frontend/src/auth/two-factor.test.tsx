import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '../i18n';
import { login, useAuth } from './session';
import { TwoFactorPrompt } from './TwoFactorPrompt';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => { fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock); });
afterEach(() => vi.unstubAllGlobals());

describe('login en deux étapes', () => {
  it('login() signale requires2FA sans ouvrir de session', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { requires2FA: true, challengeToken: 'C', trustedDeviceDays: 30 }));
    const r = await login('a@b.c', 'pw');
    expect(r).toEqual({ requires2FA: true, challengeToken: 'C', trustedDeviceDays: 30, methods: { totp: true, duo: false } });
    expect(useAuth.getState().user).toBeNull();
  });

  it('TwoFactorPrompt : le collage de 6 chiffres soumet automatiquement, avec « poste sécurisé »', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { accessToken: 'T', user: { id: 'u', email: 'a@b.c', role: 'admin', locale: 'fr', theme: 'ologicos-dark' } }));
    render(<TwoFactorPrompt challengeToken="C" trustedDays={30} onBack={() => {}} onExpired={() => {}} />);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.paste(screen.getAllByRole('textbox')[0], { clipboardData: { getData: () => '123 456' } });
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/auth/login/2fa');
    expect(JSON.parse(String(init.body))).toEqual({ challengeToken: 'C', code: '123456', trustDevice: true });
  });

  it('TwoFactorPrompt : bascule vers le code de secours et masque la case si désactivé', () => {
    render(<TwoFactorPrompt challengeToken="C" trustedDays={0} onBack={() => {}} onExpired={() => {}} />);
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /backup code|code de secours/i }));
    expect(screen.getByPlaceholderText('XXXX-XXXX')).toBeTruthy();
  });

  it('Duo : lance le push automatiquement, interroge le résultat puis ouvre la session', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fetchMock.mockResolvedValueOnce(json(200, { status: 'pending' })); // POST push
      fetchMock.mockResolvedValueOnce(json(200, { status: 'pending' })); // 1er sondage
      fetchMock.mockResolvedValueOnce(json(200, { status: 'allow', accessToken: 'T', user: { id: 'u', email: 'a@b.c', role: 'admin', locale: 'fr', theme: 'ologicos-dark' } }));
      render(<TwoFactorPrompt challengeToken="C" trustedDays={30} methods={{ totp: true, duo: true }} onBack={() => {}} onExpired={() => {}} />);
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      expect(fetchMock.mock.calls[0][0]).toBe('/api/auth/login/2fa/duo');
      expect(screen.getByRole('status')).toBeTruthy();
      await vi.advanceTimersByTimeAsync(2100);
      await vi.advanceTimersByTimeAsync(2100);
      await waitFor(() => expect(useAuth.getState().user?.email).toBe('a@b.c'));
      expect(String(fetchMock.mock.calls[1][0])).toContain('/api/auth/login/2fa/duo/status?challengeToken=C&trust=0');
    } finally { vi.useRealTimers(); }
  });

  it('Duo : un refus affiche le message et bascule vers la saisie de code', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fetchMock.mockResolvedValueOnce(json(200, { status: 'pending' }));
      fetchMock.mockResolvedValueOnce(json(200, { status: 'deny' }));
      render(<TwoFactorPrompt challengeToken="C" trustedDays={0} methods={{ totp: true, duo: true }} onBack={() => {}} onExpired={() => {}} />);
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      await vi.advanceTimersByTimeAsync(2100);
      expect(await screen.findByRole('alert')).toBeTruthy();
      expect(screen.getAllByRole('textbox').length).toBe(6);
    } finally { vi.useRealTimers(); }
  });

  it('Duo seul : pas de saisie TOTP, repli sur le code de secours', () => {
    fetchMock.mockResolvedValue(json(200, { status: 'pending' }));
    render(<TwoFactorPrompt challengeToken="C" trustedDays={0} methods={{ totp: false, duo: true }} onBack={() => {}} onExpired={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /code|saisir/i }));
    expect(screen.getByPlaceholderText('XXXX-XXXX')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /backup code|code de secours/i })).toBeNull();
  });
});
