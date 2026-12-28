import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch } from '../../auth/session';
import SsoClientsSection from './SsoClientsSection';
import i18n from '../../i18n';

vi.mock('../../auth/session', async (orig) => ({ ...(await orig<typeof import('../../auth/session')>()), apiFetch: vi.fn() }));

const client = { id: 'c1', type: 'confidential', name: 'Grafana', enabled: true, emailVerified: false, hasSecret: true, redirectUris: ['https://g.example.com/cb'], postLogoutRedirectUris: [], appUrl: null, allowedUserIds: [], allowedGroupIds: [] };
let info = { licensed: true, issuer: 'https://sso.example.com' as string | null };
const wrap = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><SsoClientsSection /></QueryClientProvider>);

describe('Serveur SSO : applications', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('fr');
    info = { licensed: true, issuer: 'https://sso.example.com' };
    vi.mocked(apiFetch).mockImplementation(async (path: string) => (path.endsWith('/info') ? info : path.endsWith('/clients') ? [client] : []) as never);
  });
  it('signale une application sans utilisateur autorisé et montre ses paramètres', async () => {
    wrap();
    expect(await screen.findByTestId('sso-c1')).toHaveTextContent('Aucun utilisateur autorisé');
    fireEvent.click(screen.getByRole('button', { name: 'Paramètres' }));
    expect(await screen.findByText('https://sso.example.com/.well-known/openid-configuration')).toBeInTheDocument();
  });
  it('avertit quand l’URL publique manque ou que la licence est absente', async () => {
    info = { licensed: true, issuer: null };
    const first = wrap();
    expect(await screen.findByTestId('sso-no-url')).toBeInTheDocument();
    first.unmount();
    info = { licensed: false, issuer: null };
    wrap();
    expect(await screen.findByTestId('sso-unlicensed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ajouter une application' })).toBeDisabled();
  });
});
