import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '../../i18n';
import i18n from '../../i18n';
import SatellitesSection from './SatellitesSection';

const sat = (o: Record<string, unknown>) => ({ siteLabel: '', enrolled: true, version: '0.5.0', hostInfo: null, lastSeenAt: null, createdAt: '', ...o });
let available = true;
let outdated = false;
const calls: { url: string; method: string; body?: unknown }[] = [];

beforeEach(async () => {
  await i18n.changeLanguage('fr');
  available = true; outdated = false; calls.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url: String(url), method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (method === 'POST' && String(url).endsWith('/satellites')) return new Response(JSON.stringify({ satellite: sat({ id: 'n', name: 'Lyon', status: 'pending' }), enrollToken: 'olenr_n.x', deploy: { script: 'bash install.sh --role satellite', docker: 'docker-cmd', compose: 'compose-cmd' } }), { status: 201 });
    if (method === 'POST' && String(url).endsWith('/a/update')) return new Response(JSON.stringify({ accepted: true, tag: 'v0.6.0' }), { status: 202 });
    return new Response(JSON.stringify({ available, items: [sat({ id: 'a', name: 'Site Nord', siteLabel: 'Entrepôt', status: 'online', outdated, update: outdated ? { step: 'restarting', status: 'running', percent: 90, to: '0.6.0', code: null, at: '' } : null }), sat({ id: 'b', name: 'Site Sud', status: 'revoked' })] }), { status: 200 });
  }));
});
afterEach(() => vi.unstubAllGlobals());
const wrap = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><SatellitesSection /></QueryClientProvider>);

describe('Satellites', () => {
  it('satellite en retard sans mise à jour en cours : POST /update', async () => {
    outdated = true;
    vi.mocked(fetch).mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET'; calls.push({ url: String(url), method });
      if (method === 'POST') return new Response(JSON.stringify({ accepted: true, tag: 'v0.6.0' }), { status: 202 });
      return new Response(JSON.stringify({ available: true, items: [sat({ id: 'a', name: 'Site Nord', status: 'online', outdated: true, update: null })] }), { status: 200 });
    });
    wrap();
    fireEvent.click(await screen.findByRole('button', { name: 'Mettre à jour' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/satellites/a/update'))).toBe(true));
  });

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

  it('satellite en retard : bouton de mise à jour pilotée (état affiché tant qu\'elle tourne)', async () => {
    outdated = true;
    wrap();
    await screen.findByText('Site Nord');
    expect(screen.getByTestId('satellite-update-a').textContent).toContain('0.6.0');
    expect(screen.queryByRole('button', { name: 'Mettre à jour' })).toBeNull(); // déjà en cours
  });

  it('textes FR et EN présents pour toutes les clés utilisées', async () => {
    await i18n.changeLanguage('en');
    expect(i18n.t('system.satellites.status.online')).toBe('Online');
    expect(i18n.t('system.sections.satellites')).toBe('Satellites (remote sites)');
  });
});

describe('Satellites : hôte Docker lié', () => {
  it('lie un hôte Docker : PUT /docker-host avec l\'id choisi', async () => {
    vi.mocked(fetch).mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET'; calls.push({ url: String(url), method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (method === 'PUT') return new Response(JSON.stringify(sat({ id: 'a', name: 'Site Nord', status: 'online', dockerHostId: 'd1' })), { status: 200 });
      if (String(url).endsWith('/deploy-targets')) return new Response(JSON.stringify({ items: [{ kind: 'docker', instanceId: 'd1', name: 'dk-lyon', host: '10.0.0.6', module: 'docker-manager' }, { kind: 'ssh', instanceId: 'h1', name: 'srv', host: '10.0.0.5', module: 'linux-host-monitor' }] }), { status: 200 });
      return new Response(JSON.stringify({ available: true, items: [sat({ id: 'a', name: 'Site Nord', status: 'online', dockerHostId: null, update: null })] }), { status: 200 });
    });
    wrap();
    fireEvent.click(await screen.findByRole('button', { name: 'Lier un hôte Docker' }));
    const select = await screen.findByLabelText('Hôte Docker');
    await waitFor(() => expect(screen.getByRole('option', { name: /dk-lyon/ })).toBeTruthy());
    expect(screen.queryByRole('option', { name: /srv/ })).toBeNull(); // seuls les hôtes Docker
    fireEvent.change(select, { target: { value: 'd1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT' && c.url.endsWith('/satellites/a/docker-host') && (c.body as { dockerHostId: string }).dockerHostId === 'd1')).toBe(true));
  });

  it('affiche l\'hôte lié et l\'étape de la mise à jour pilotée par la console', async () => {
    vi.mocked(fetch).mockImplementation(async (url: RequestInfo | URL) => {
      if (String(url).endsWith('/deploy-targets')) return new Response(JSON.stringify({ items: [{ kind: 'docker', instanceId: 'd1', name: 'dk-lyon', host: null, module: 'docker-manager' }] }), { status: 200 });
      return new Response(JSON.stringify({ available: true, items: [sat({ id: 'a', name: 'Site Nord', status: 'online', dockerHostId: 'd1', outdated: true, update: { step: 'reconnect', status: 'running', percent: 80, to: '0.6.0', code: null, at: '' } })] }), { status: 200 });
    });
    wrap();
    expect(await screen.findByText('Hôte Docker lié : dk-lyon')).toBeTruthy();
    expect((await screen.findByTestId('satellite-update-a')).textContent).toContain('attente de la reconnexion');
  });
});
