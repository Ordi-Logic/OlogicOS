import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import i18n from '../i18n';
import { LoginScreen } from './LoginScreen';
import { ResetPasswordPage } from './ResetPasswordPage';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(async () => { await i18n.changeLanguage('fr'); fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock); localStorage.clear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

const server = (email: boolean) => async (url: string) => (url === '/api/auth/providers' ? json(200, []) : url === '/api/auth/password/options' ? json(200, { email }) : json(200, { ok: true }));
const bodyOf = (url: string) => JSON.parse(String((fetchMock.mock.calls.find((c) => c[0] === url) as [string, RequestInit])[1].body));

describe('Mot de passe oublié', () => {
  it('lien absent quand le serveur ne sait pas envoyer de courriel', async () => {
    fetchMock.mockImplementation(server(false));
    render(<LoginScreen />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/auth/password/options', expect.anything()));
    expect(screen.queryByText('Mot de passe oublié ?')).toBeNull();
  });

  it('demande : adresse envoyée, message neutre', async () => {
    fetchMock.mockImplementation(server(true));
    render(<LoginScreen />);
    fireEvent.click(await screen.findByText('Mot de passe oublié ?'));
    fireEvent.change(screen.getByLabelText(/Adresse e-mail/i), { target: { value: 'a@b.ca' } });
    fireEvent.click(screen.getByRole('button', { name: 'Envoyer le lien' }));
    expect((await screen.findByRole('status')).textContent).toContain('Si un compte correspond');
    expect(bodyOf('/api/auth/password/forgot')).toEqual({ email: 'a@b.ca' });
  });
});

describe('Page de réinitialisation', () => {
  const TOKEN = 't'.repeat(43);
  const fill = (a: string, b: string) => {
    fireEvent.change(screen.getByLabelText('Nouveau mot de passe'), { target: { value: a } });
    fireEvent.change(screen.getByLabelText('Confirmer le mot de passe'), { target: { value: b } });
    fireEvent.click(screen.getByRole('button', { name: 'Changer le mot de passe' }));
  };

  it('jeton retiré de l’URL, confirmation exigée puis mot de passe changé', async () => {
    window.history.replaceState(null, '', `/reset-password#token=${TOKEN}`);
    fetchMock.mockImplementation(server(true));
    render(<ResetPasswordPage />);
    await screen.findByLabelText('Nouveau mot de passe');
    expect(window.location.hash).toBe('');
    fill('nouveau-secret', 'autre');
    expect((await screen.findByRole('alert')).textContent).toContain('ne correspondent pas');
    fill('nouveau-secret', 'nouveau-secret');
    expect((await screen.findByRole('status')).textContent).toContain('Mot de passe changé');
    expect(bodyOf('/api/auth/password/reset')).toEqual({ token: TOKEN, newPassword: 'nouveau-secret' });
  });

  it('lien expiré', async () => {
    window.history.replaceState(null, '', `/reset-password#token=${TOKEN}`);
    fetchMock.mockResolvedValue(json(400, { error: 'invalid_token' }));
    render(<ResetPasswordPage />);
    expect((await screen.findByRole('alert')).textContent).toContain('plus valide');
  });
});
