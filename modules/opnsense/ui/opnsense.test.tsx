import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import fr from '../locales/fr.json';
import en from '../locales/en.json';

const apiFetch = vi.fn();
vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useAuthRole: () => true,
  useModuleEvents: () => {},
  useInstances: () => ({ data: [{ id: 'i1', name: 'fw1', enabled: true, status: 'ok' }] }),
  InstancePicker: () => null,
}));

import Workspace from './Workspace';
import Widget from './Widget';

const SRV = '22222222-2222-3333-4444-555555555555';
const CRT = '33333333-2222-3333-4444-555555555555';

const snapshot = (extra: Record<string, unknown> = {}) => ({
  ts: '2026-01-01T00:00:00Z', status: 'ok',
  system: { name: 'fw', version: '24.7', uptimeSec: 100, loadAvg: [], cpuPct: 5, mem: { totalB: 1, usedB: 1, pct: 10 }, disk: null, tempC: null },
  interfaces: [], gateways: [], services: [], wan: null, pf: { states: 1 }, counts: { rules: 1, leases: 1, vpn: 0 },
  capabilities: { haproxy: false, nginx: false, acme: false }, proxy: {}, ...extra,
});
const withPlugins = (acme: Record<string, unknown>, hp: 'running' | 'stopped' | 'error' = 'running') => snapshot({
  capabilities: { haproxy: true, nginx: false, acme: true }, proxy: { haproxy: { status: hp }, acme },
});

let snap: ReturnType<typeof snapshot>;
const posts: { url: string; method?: string; json?: unknown }[] = [];

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:opnsense', fr, true, true);
  i18n.addResourceBundle('en', 'mod:opnsense', en, true, true);
  await i18n.changeLanguage('fr');
});
beforeEach(() => {
  apiFetch.mockReset(); posts.length = 0;
  apiFetch.mockImplementation(async (url: string, opts?: { method?: string; json?: unknown }) => {
    if (opts?.method) posts.push({ url, method: opts.method, json: opts.json });
    if (url.endsWith('/latest')) return { snapshot: snap, pendingChanges: false };
    if (url.includes('/history')) return { samples: [] };
    if (url.endsWith('/acme/certificates')) return { certificates: [
      { uuid: CRT, enabled: true, commonName: 'a.example.org', altNames: ['b.example.org'], ca: "Let's Encrypt", challenge: 'DNS-01', status: 'ok', lastUpdate: null, daysLeft: 5, estimated: false },
    ] };
    if (url.endsWith('/acme/accounts')) return { accounts: [] };
    if (url.endsWith('/acme/automations')) return { automations: [] };
    if (url.endsWith('/haproxy/frontends')) return { frontends: [] };
    if (url.endsWith('/haproxy/backends')) return { backends: [] };
    if (url.endsWith('/haproxy/servers')) return { servers: [{ uuid: SRV, enabled: true, name: 'web1', address: '10.0.0.5', port: 8080, weight: 10, mode: 'active', health: null }] };
    return {};
  });
});

describe('Workspace : onglets conditionnels', () => {
  it('sans plugin : uniquement les 4 onglets de base', async () => {
    snap = snapshot();
    render(<Workspace initialInstanceId="i1" />);
    await screen.findByRole('tab', { name: fr.tabs.overview });
    expect(screen.getAllByRole('tab')).toHaveLength(4);
    expect(screen.queryByRole('tab', { name: fr.tabs.acme })).toBeNull();
    expect(screen.queryByRole('tab', { name: fr.tabs.haproxy })).toBeNull();
    expect(screen.queryByRole('tab', { name: fr.tabs.nginx })).toBeNull();
  });

  it('plugins détectés : seuls les onglets correspondants apparaissent (pas Nginx ici)', async () => {
    snap = withPlugins({ total: 1, ok: 0, expiringSoon: 1, failed: 0, minDaysLeft: 5 });
    render(<Workspace initialInstanceId="i1" />);
    await screen.findByRole('tab', { name: fr.tabs.acme });
    expect(screen.getByRole('tab', { name: fr.tabs.haproxy })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: fr.tabs.nginx })).toBeNull();
    expect(screen.getAllByRole('tab')).toHaveLength(6);
  });

  it("onglet ACME : jours restants, SANs, challenge et renouvellement d'un certificat", async () => {
    snap = withPlugins({ total: 1, ok: 0, expiringSoon: 1, failed: 0, minDaysLeft: 5 });
    render(<Workspace initialInstanceId="i1" />);
    fireEvent.click(await screen.findByRole('tab', { name: fr.tabs.acme }));
    const row = await screen.findByTestId('opnsense-acme-row');
    expect(row).toHaveTextContent('a.example.org');
    expect(row).toHaveTextContent('b.example.org');
    expect(row).toHaveTextContent('DNS-01');
    expect(row).toHaveTextContent('5 jours');
    expect(screen.getByRole('meter')).toHaveAttribute('aria-valuenow', '5');
    fireEvent.click(screen.getByRole('button', { name: fr.acme.renew }));
    await waitFor(() => expect(posts.some((p) => p.url.endsWith(`/acme/certificates/${CRT}/renew`) && p.method === 'POST')).toBe(true));
  });

  it("onglet HAProxy : bouton « Tester & Appliquer » et édition d'un real server", async () => {
    snap = withPlugins({ total: 0, ok: 0, expiringSoon: 0, failed: 0, minDaysLeft: null });
    render(<Workspace initialInstanceId="i1" />);
    fireEvent.click(await screen.findByRole('tab', { name: fr.tabs.haproxy }));
    fireEvent.click(await screen.findByRole('button', { name: fr.haproxy.testAndApply }));
    await waitFor(() => expect(posts.some((p) => p.url.endsWith('/haproxy/apply'))).toBe(true));

    fireEvent.click(await screen.findByRole('button', { name: fr.edit }));
    const form = await screen.findByTestId('opnsense-haproxy-edit');
    const port = form.querySelector('input[type=number]') as HTMLInputElement;
    fireEvent.change(port, { target: { value: '70000' } });
    expect(screen.getByRole('button', { name: fr.save })).toBeDisabled(); // port hors plage
    fireEvent.change(port, { target: { value: '9090' } });
    fireEvent.click(screen.getByRole('button', { name: fr.save }));
    await waitFor(() => expect(posts.find((p) => p.method === 'PUT')?.json).toMatchObject({ address: '10.0.0.5', port: 9090, mode: 'active' }));
  });

  it('configtest refusé : message dédié, aucune confusion avec un succès', async () => {
    snap = withPlugins({ total: 0, ok: 0, expiringSoon: 0, failed: 0, minDaysLeft: null });
    const base = apiFetch.getMockImplementation()!;
    const { ApiError } = await import('@ologicos/sdk');
    apiFetch.mockImplementation(async (url: string, opts?: { method?: string }) => {
      if (url.endsWith('/haproxy/apply')) throw new ApiError(422, 'CONFIGTEST_FAILED');
      return base(url, opts);
    });
    render(<Workspace initialInstanceId="i1" />);
    fireEvent.click(await screen.findByRole('tab', { name: fr.tabs.haproxy }));
    fireEvent.click(await screen.findByRole('button', { name: fr.haproxy.testAndApply }));
    expect(await screen.findByTestId('opnsense-haproxy-error')).toHaveTextContent(fr.haproxy.configtestFailed);
    expect(screen.queryByText(fr.haproxy.applied)).toBeNull();
  });
});

describe('Widget : ligne de synthèse proxy / SSL', () => {
  it('absente quand aucun plugin n’est détecté', async () => {
    snap = snapshot();
    render(<Widget mode="single" instanceId="i1" />);
    await screen.findByTestId('opnsense-widget');
    await waitFor(() => expect(apiFetch).toHaveBeenCalled());
    expect(screen.queryByTestId('opnsense-proxy-line')).toBeNull();
  });

  it('HAProxy actif + certificats OK', async () => {
    snap = withPlugins({ total: 8, ok: 8, expiringSoon: 0, failed: 0, minDaysLeft: 60 });
    render(<Widget mode="single" instanceId="i1" />);
    const line = await screen.findByTestId('opnsense-proxy-line');
    expect(line).toHaveTextContent('HAProxy Actif');
    expect(line).toHaveTextContent('8 SSL OK');
    expect(line).not.toHaveTextContent('Nginx');
  });

  it('certificat proche de l’expiration → « Expire dans 5 j »', async () => {
    snap = withPlugins({ total: 8, ok: 7, expiringSoon: 1, failed: 0, minDaysLeft: 5 });
    render(<Widget mode="single" instanceId="i1" />);
    expect(await screen.findByTestId('opnsense-proxy-line')).toHaveTextContent('Expire dans 5 j');
  });

  it('service en erreur et renouvellement en échec', async () => {
    snap = withPlugins({ total: 2, ok: 1, expiringSoon: 0, failed: 1, minDaysLeft: 40 }, 'error');
    render(<Widget mode="single" instanceId="i1" />);
    const line = await screen.findByTestId('opnsense-proxy-line');
    expect(line).toHaveTextContent('HAProxy Erreur');
    expect(line).toHaveTextContent('1 renouvellement en échec');
  });
});

describe('i18n', () => {
  const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' && v !== null ? keys(v, `${p}${k}.`) : [`${p}${k}`]));
  it('FR et EN exposent exactement les mêmes clés', () => {
    expect(keys(en).sort()).toEqual(keys(fr).sort());
  });
});
