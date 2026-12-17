import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '../../i18n';
import i18n from '../../i18n';
import SatellitesSection from './SatellitesSection';

const sat = (o: Record<string, unknown>) => ({ siteLabel: '', enrolled: true, version: '0.5.0', hostInfo: null, lastSeenAt: null, createdAt: '', ...o });
let available = true;
const calls: { url: string; method: string; body?: unknown }[] = [];

beforeEach(async () => {
  await i18n.changeLanguage('fr');
  available = true; calls.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url: String(url), method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (method === 'POST' && String(url).endsWith('/satellites')) return new Response(JSON.stringify({ satellite: sat({ id: 'n', name: 'Lyon', status: 'pending' }), enrollToken: 'olenr_n.x', deploy: { script: 'bash install.sh --role satellite', docker: 'docker-cmd', compose: 'compose-cmd' } }), { status: 201 });
    return new Response(JSON.stringify({ available, items: [sat({ id: 'a', name: 'Site Nord', siteLabel: 'Entrepôt', status: 'online' }), sat({ id: 'b', name: 'Site Sud', status: 'revoked' })] }), { status: 200 });
  }));
});
afterEach(() => vi.unstubAllGlobals());
const wrap = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><SatellitesSection /></QueryClientProvider>);

describe('Satellites', () => {
  it('liste les satellites avec leur statut', async () => {
    wrap();
    expect(await screen.findByText('Site Nord')).toBeTruthy();
    expect(screen.getByText('En ligne')).toBeTruthy();
    expect(screen.getByText('Révoqué')).toBeTruthy();
  });

  it('sans licence Enterprise : message et création désactivée', async () => {
    available = false;
    wrap();
    await screen.findByText('Site Nord');
    expect(screen.getByText(/réservés à l'édition Enterprise/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Ajouter un satellite' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('création : envoie le nom puis affiche les commandes de déploiement', async () => {
    wrap();
    await screen.findByText('Site Nord');
    fireEvent.click(screen.getByRole('button', { name: 'Ajouter un satellite' }));
    fireEvent.change(await screen.findByLabelText('Nom'), { target: { value: 'Lyon' } });
    fireEvent.click(screen.getByRole('button', { name: 'Créer' }));
    expect(await screen.findByText('Commandes de déploiement')).toBeTruthy();
    expect(screen.getByText('bash install.sh --role satellite')).toBeTruthy();
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ name: 'Lyon' }));
  });

  it('textes FR et EN présents pour toutes les clés utilisées', async () => {
    await i18n.changeLanguage('en');
    expect(i18n.t('system.satellites.status.online')).toBe('Online');
    expect(i18n.t('system.sections.satellites')).toBe('Satellites (remote sites)');
  });
});
