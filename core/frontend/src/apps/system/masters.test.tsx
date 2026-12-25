import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import i18n from '../../i18n';
import { getAccessToken, login, refreshSession, useAuth } from '../../auth/session';
import { useMasterNode } from '../../auth/masterNode';
import { MasterBanner } from '../../shell/MasterBanner';
import SatellitesSection from './SatellitesSection';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const sat = (o: Record<string, unknown>) => ({ siteLabel: '', enrolled: true, version: '1.0.0', status: 'online', outdated: false, hostInfo: null, lastSeenAt: null, createdAt: '', masterCapable: true, masterRole: null, ...o });
const master = (o: Record<string, unknown>) => ({ online: true, ready: true, active: false, reasons: [], warnings: [], missingModules: [], version: '1.0.0', channelUrl: null, priority: 0, ...o });
const user = { id: 'u', email: 'a@b.c', role: 'admin', locale: 'fr', theme: 'ologicos-dark' };
let calls: { url: string; method: string; body?: unknown }[] = [];
let items: unknown[] = []; let masters: Record<string, unknown> = {}; let reply: ((url: string, method: string) => Response | null) | null = null;

beforeEach(async () => {
  await i18n.changeLanguage('fr'); calls = []; reply = null; useMasterNode.setState({ info: null, switching: false });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'; calls.push({ url: String(url), method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const r = reply?.(String(url), method); if (r) return r;
    if (String(url) === '/api/system/masters') return json(200, masters);
    if (method !== 'GET') return json(200, { erased: false });
    return json(200, { available: true, items });
  }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const wrap = (el: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{el}</QueryClientProvider>);

describe('Maîtres', () => {
  it('désignation : accord explicite exigé, champs vides non envoyés, erreur traduite', async () => {
    items = [sat({ id: 'a', name: 'Lyon' }), sat({ id: 'b', name: 'Nice', masterCapable: false })];
    wrap(<SatellitesSection />);
    const open = await screen.findAllByRole('button', { name: 'Désigner maître secondaire' }); expect(open).toHaveLength(1);
    expect(calls.some((c) => c.url === '/api/system/masters')).toBe(false);
    fireEvent.click(open[0]!);
    const dialog = screen.getByRole('dialog'); const submit = [...dialog.querySelectorAll('button')].find((b) => b.type === 'submit')!;
    expect(submit).toBeDisabled();
    fireEvent.click(screen.getByLabelText(/clé maître et l'accès à la base/)); expect(submit).toBeEnabled();
    reply = (_u, m) => (m === 'PUT' ? json(409, { error: 'MONGO_UNREACHABLE', message: 'MONGO_UNREACHABLE' }) : null);
    fireEvent.click(submit);
    expect(await screen.findByText(/n'est pas joignable depuis ce satellite/)).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'PUT')).toMatchObject({ url: '/api/system/satellites/a/master-role', body: { confirm: true } });
    // Champ laissé vide : aucune URI envoyée (le maître transmet la sienne), et pas de pré-remplissage par le navigateur.
    expect(calls.find((c) => c.method === 'PUT')?.body).not.toHaveProperty('mongoUri');
    expect(document.querySelector('input[name="master-mongo-uri"]')).toHaveAttribute('autocomplete', 'new-password');
    expect(Object.keys(calls.find((c) => c.method === 'PUT')!.body as object)).toEqual(['confirm']);
  });

  it('déploiement SSH : option maître secondaire envoyée, absente pour un hôte Docker', async () => {
    items = [sat({ id: 'a', name: 'Lyon' })];
    reply = (u) => (u.endsWith('/deploy-targets') ? json(200, { items: [{ kind: 'ssh', instanceId: 'h1', name: 'srv', host: null, module: 'm' }, { kind: 'docker', instanceId: 'd1', name: 'dk', host: null, module: 'm' }] }) : null);
    wrap(<SatellitesSection />);
    fireEvent.click(await screen.findByRole('button', { name: 'Déployer sur un hôte' }));
    await screen.findByRole('option', { name: /srv/ });
    fireEvent.change(screen.getByLabelText('Nom'), { target: { value: 'Paris' } });
    const select = screen.getByRole('option', { name: /srv/ }).closest('select')!;
    fireEvent.change(select, { target: { value: 'docker:d1' } }); expect(screen.queryByLabelText(/pourra devenir maître secondaire/)).toBeNull();
    fireEvent.change(select, { target: { value: 'ssh:h1' } }); fireEvent.click(screen.getByLabelText(/pourra devenir maître secondaire/));
    fireEvent.click(screen.getByLabelText(/Je confirme/)); fireEvent.click(screen.getByRole('button', { name: 'Déployer' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST' && c.url.endsWith('/satellites/deploy'))?.body).toMatchObject({ name: 'Paris', mode: 'systemd', secondary: true, target: { kind: 'ssh', instanceId: 'h1' } }));
  });

  it('conversion : satellite ordinaire en ligne seulement, hôte présélectionné, accord exigé, commande manuelle à la demande', async () => {
    const plain = { masterCapable: false, hostInfo: { hostname: 'h', platform: 'linux', arch: 'x64', node: 'v22', address: '10.0.0.5' } };
    items = [sat({ id: 'a', name: 'Lyon' }), sat({ id: 'b', name: 'Nice', ...plain }), sat({ id: 'c', name: 'Metz', ...plain, status: 'offline' }), sat({ id: 'd', name: 'Pau', ...plain, outdated: true }),
      sat({ id: 'e', name: 'Brest', ...plain, deploy: { step: 'failed', status: 'failed', percent: 0, kind: 'ssh', target: 'srv', code: 'WRONG_HOST', at: '', action: 'convert' } })];
    reply = (u) => (u.endsWith('/deploy-targets') ? json(200, { items: [{ kind: 'ssh', instanceId: 'h0', name: 'autre', host: '10.0.0.4', module: 'm' }, { kind: 'ssh', instanceId: 'h1', name: 'srv', host: '10.0.0.5', module: 'm' }, { kind: 'docker', instanceId: 'd1', name: 'dk', host: null, module: 'm' }] })
      : u.includes('/convert-command') ? json(200, { command: 'sudo bash install.sh --convert-secondary' }) : null);
    wrap(<SatellitesSection />);
    const open = await screen.findAllByRole('button', { name: 'Convertir en maître secondaire' }); expect(open).toHaveLength(3); expect(open[1]).toBeDisabled();
    expect(screen.getByTestId('satellite-deploy-e')).toHaveTextContent(/Conversion échouée.*autre satellite/);
    fireEvent.click(open[0]!);
    const host = (await screen.findByRole('option', { name: /srv/ })).closest('select')!; expect(host.value).toBe('h1'); expect(screen.queryByRole('option', { name: /dk/ })).toBeNull();
    const submit = screen.getByRole('button', { name: 'Convertir' }); expect(submit).toBeDisabled(); expect(calls.some((c) => c.url.includes('/convert-command'))).toBe(false);
    const details = screen.getByText(/Pas d'accès SSH/).closest('details')!; details.open = true; fireEvent(details, new Event('toggle'));
    expect(await screen.findByTestId('convert-command')).toHaveTextContent('--convert-secondary');
    fireEvent.click(screen.getByLabelText(/coupés brièvement/)); fireEvent.click(submit);
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')).toMatchObject({ url: '/api/system/satellites/b/convert', body: { port: 3000, confirm: true, target: { kind: 'ssh', instanceId: 'h1' } } }));
  });

  it('panneau : états, motif, bascule confirmée, retour automatique', async () => {
    items = [sat({ id: 'a', name: 'Lyon', masterRole: { priority: 1, channelUrl: 'https://l:3001', ownMongoUri: false } })];
    masters = { available: true, activeId: 'p', failback: false, failbackDelaySeconds: 300, switchingTo: null, items: [master({ id: 'p', kind: 'primary', name: 'Principal', active: true }), master({ id: 'a', kind: 'secondary', name: 'Lyon', priority: 1 }), master({ id: 'c', kind: 'secondary', name: 'Nice', priority: 2, ready: false, reasons: ['KEY_MISMATCH'] })] };
    wrap(<SatellitesSection />);
    expect(await screen.findByTestId('master-p')).toHaveTextContent('Actif'); expect(screen.getByTestId('master-c')).toHaveTextContent(/pas prêt.*clés de chiffrement/);
    fireEvent.click(screen.getByLabelText(/Rendre la main automatiquement/));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ failback: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Promouvoir' }));
    expect(calls.some((c) => c.url.endsWith('/promote'))).toBe(false);
    fireEvent.click(screen.getAllByRole('button', { name: 'Promouvoir' }).at(-1)!);
    await waitFor(() => expect(calls.find((c) => c.url.endsWith('/promote'))?.body).toEqual({ id: 'a', confirm: true }));
  });

  it('retrait du rôle hors ligne : rappelle de renouveler la clé maître', async () => {
    items = [sat({ id: 'a', name: 'Lyon', masterRole: { priority: 1, channelUrl: 'https://l:3001', ownMongoUri: false } })];
    masters = { available: true, activeId: 'p', failback: false, failbackDelaySeconds: 300, switchingTo: null, items: [] };
    wrap(<SatellitesSection />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retirer le rôle de maître' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Retirer le rôle de maître' }).at(-1)!);
    expect(await screen.findByText(/satellite est hors ligne/)).toBeInTheDocument(); expect(screen.getByText(/crypto:rotate/)).toBeInTheDocument();
  });
});

describe('Bascule entre maîtres', () => {
  it('renouvellement de session pendant une bascule : attend le nouveau maître, ne déconnecte pas', async () => {
    reply = () => json(200, { accessToken: 'T1', user }); await login('a@b.c', 'pw');
    vi.useFakeTimers(); let n = 0;
    reply = () => (++n < 3 ? json(503, { error: 'MASTER_SWITCHING' }) : json(200, { accessToken: 'T2', user }));
    const p = refreshSession(); await vi.advanceTimersByTimeAsync(1000);
    expect(useAuth.getState().status).toBe('authed'); expect(useMasterNode.getState().switching).toBe(true);
    await vi.advanceTimersByTimeAsync(5000); expect((await p)?.id).toBe('u'); expect(getAccessToken()).toBe('T2');
  });

  it('bandeau : bascule, secondaire actif, page relayée (fermable), rien sur un maître seul', async () => {
    let node: unknown = { role: 'primary', state: 'active', switching: false, active: 'primary' };
    reply = (u) => (u === '/api/node' ? json(200, node) : null);
    vi.useFakeTimers(); wrap(<MasterBanner />);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); }); expect(screen.queryByTestId('master-banner')).toBeNull();
    node = { role: 'secondary', state: 'standby', switching: true, active: null }; await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(screen.getByTestId('master-banner')).toHaveTextContent('Bascule en cours');
    node = { role: 'secondary', state: 'active', switching: false, active: 'secondary' }; await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(screen.getByTestId('master-banner')).toHaveTextContent('maître secondaire est actif');
    node = { role: 'secondary', state: 'standby', switching: false, active: 'primary' }; await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(screen.getByTestId('master-banner')).toHaveTextContent('maître en veille');
    fireEvent.click(screen.getByRole('button', { name: 'Fermer' })); expect(screen.queryByTestId('master-banner')).toBeNull();
  });
});
