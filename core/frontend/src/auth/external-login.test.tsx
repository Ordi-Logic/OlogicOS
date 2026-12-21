import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import i18n from '../i18n';
import { LoginScreen } from './LoginScreen';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const PROVIDERS = [{ id: 'ad1', type: 'ldap', name: 'Active Directory' }, { id: 'kc', type: 'oidc', name: 'Keycloak' }];
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(async () => { await i18n.changeLanguage('fr'); fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock); localStorage.clear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

describe('Connexion : fournisseurs externes', () => {
  it('sans fournisseur : écran local inchangé (courriel, pas de sélecteur ni de bouton SSO)', async () => {
    fetchMock.mockResolvedValue(json(200, []));
    render(<LoginScreen />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/auth/providers', expect.anything()));
    expect(screen.queryByTestId('login-source')).toBeNull();
    expect(screen.queryByTestId('login-oidc')).toBeNull();
  });

  it('LDAP : sélecteur de source, champ identifiant (non courriel) et providerId envoyé', async () => {
    fetchMock.mockImplementation(async (url: string) => (url === '/api/auth/providers' ? json(200, PROVIDERS) : json(200, { accessToken: 'T', user: { id: 'u', email: 'a@b.c', role: 'viewer', locale: 'fr', theme: 'ologicos-dark' } })));
    render(<LoginScreen />);
    const sel = await screen.findByTestId('login-source');
    fireEvent.change(sel, { target: { value: 'ad1' } });
    const user = screen.getByLabelText(/Identifiant/i) as HTMLInputElement;
    expect(user.type).toBe('text');
    fireEvent.change(user, { target: { value: 'alice' } });
    fireEvent.change(screen.getByLabelText(/Mot de passe/i), { target: { value: 'pw' } });
    fireEvent.click(screen.getByRole('button', { name: /Se connecter/i }));
    await waitFor(() => expect(fetchMock.mock.calls.some((c) => c[0] === '/api/auth/login')).toBe(true));
    const call = fetchMock.mock.calls.find((c) => c[0] === '/api/auth/login') as [string, RequestInit];
    expect(JSON.parse(String(call[1].body))).toEqual({ email: 'alice', password: 'pw', providerId: 'ad1' });
  });

  it('local : aucun providerId dans la requête', async () => {
    fetchMock.mockImplementation(async (url: string) => (url === '/api/auth/providers' ? json(200, PROVIDERS) : json(401, { error: 'invalid_credentials' })));
    render(<LoginScreen />);
    await screen.findByTestId('login-source');
    fireEvent.change(screen.getByLabelText(/Adresse e-mail/i), { target: { value: 'a@b.c' } });
    fireEvent.change(screen.getByLabelText(/Mot de passe/i), { target: { value: 'pw' } });
    fireEvent.click(screen.getByRole('button', { name: /Se connecter/i }));
    await screen.findByRole('alert');
    const call = fetchMock.mock.calls.find((c) => c[0] === '/api/auth/login') as [string, RequestInit];
    expect(JSON.parse(String(call[1].body))).toEqual({ email: 'a@b.c', password: 'pw' });
  });

  it('OIDC : bouton de redirection vers /api/auth/oidc/:id/start', async () => {
    fetchMock.mockResolvedValue(json(200, PROVIDERS));
    render(<LoginScreen />);
    const link = (await screen.findByText(/Se connecter avec Keycloak/i)) as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/api/auth/oidc/kc/start');
  });

  it('retour OIDC en échec : message traduit depuis ?auth_error et URL nettoyée', async () => {
    fetchMock.mockResolvedValue(json(200, []));
    window.history.replaceState(null, '', '/?auth_error=not_provisioned');
    render(<LoginScreen />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/n'est pas autorisé/);
    expect(window.location.search).toBe('');
  });
});
