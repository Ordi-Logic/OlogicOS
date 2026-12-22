import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import type { Snapshot } from './useCloudflare';

const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  ts: '2026-01-01T00:00:00Z', status: 'ok', token: { status: 'active', expiresOn: null },
  zones: [{ id: 'a'.repeat(32), name: 'example.com', status: 'active', paused: false, plan: 'Free', nameServers: ['a.ns.cloudflare.com'], records: 2 }],
  tunnels: [{ id: 't1', name: 'home', status: 'down', connections: [] }],
  ddns: { ts: '2026-01-01T00:00:00Z', ip: { ipv4: '203.0.113.7', ipv6: null }, results: [{ name: 'home.example.com', type: 'A', status: 'unchanged', ip: '203.0.113.7' }], error: null },
  counts: { zones: 1, activeZones: 1, records: 2, tunnels: 1, tunnelsDown: 1, ddnsRecords: 1 }, unavailable: [], ...over,
});
const apiFetch = vi.fn();

vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useModuleEvents: () => undefined,
  useAuthRole: () => true,
  InstancePicker: () => null,
  useInstances: () => ({ data: [{ id: 'a', name: 'CF-Main', enabled: true, status: 'ok', config: { accountId: 'b'.repeat(32) } }] }),
}));

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:cloudflare', fr, true, true);
  i18n.addResourceBundle('en', 'mod:cloudflare', en, true, true);
  await i18n.changeLanguage('fr');
});

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockImplementation(async (url: string, opts?: { method?: string }) => {
    if (url.endsWith('/latest')) return { snapshot: snap() };
    if (url.includes('/records') && !opts?.method) return { zone: 'example.com', records: [
      { id: '1'.repeat(32), type: 'A', name: 'home.example.com', content: '198.51.100.1', ttl: 1, proxied: false, proxiable: true, comment: null, modifiedOn: null },
      { id: '2'.repeat(32), type: 'TXT', name: 'example.com', content: '"v=spf1 -all"', ttl: 300, proxied: false, proxiable: false, comment: null, modifiedOn: null },
    ] };
    if (url.endsWith('/tunnels')) return { tunnels: [{ id: 't1', name: 'home', status: 'down', connections: [] }] };
    if (url.endsWith('/test-connection')) return { ok: true, zoneCount: 2, zones: ['example.com', 'example.org'] };
    return { ok: true };
  });
});

describe('locales', () => {
  it('FR et EN ont exactement les mêmes clés', () => {
    const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v as object, `${p}${k}.`) : [`${p}${k}`]));
    expect(keys(fr).sort()).toEqual(keys(en).sort());
  });
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : /\.tsx?$/.test(f) && !f.includes('.test.') ? [join(d, f)] : []));
  it('aucune couleur hexadécimale en dur dans l\'UI du module', () => {
    for (const file of walk(__dirname)) expect(readFileSync(file, 'utf8'), file).not.toMatch(/#[0-9a-fA-F]{3,8}\b(?!\w)/);
  });
  it('toutes les clés statiques utilisées par t(...) existent', () => {
    const has = (o: unknown, path: string) => path.split('.').reduce<unknown>((a, k) => (a && typeof a === 'object' ? (a as Record<string, unknown>)[k] : undefined), o) !== undefined;
    const missing: string[] = [];
    for (const file of walk(__dirname)) for (const m of readFileSync(file, 'utf8').matchAll(/\bt\(\s*'([A-Za-z0-9_.-]+)'/g)) if (!has(fr, m[1]) && !has(fr, `${m[1]}_other`)) missing.push(`${file}: ${m[1]}`);
    expect(missing).toEqual([]);
  });
  it('les clés dynamiques (statuts, réglages, événements) existent', () => {
    for (const k of ['ssl', 'always_use_https', 'development_mode', 'security_level', 'min_tls_version']) expect(fr.zone.setting).toHaveProperty(k);
    for (const k of ['healthy', 'degraded', 'down', 'inactive', 'unknown']) expect(fr.tunnels.status).toHaveProperty(k);
    for (const k of ['updated', 'unchanged', 'would_update', 'failed', 'not_found', 'ip_unavailable']) expect(fr.ddns.status).toHaveProperty(k);
    for (const k of ['metrics', 'down', 'recovered', 'record-changed', 'action']) expect(fr.events).toHaveProperty(k);
  });
});

describe('Widget', () => {
  it('instance unique : zones, enregistrements, tunnels hors ligne et DDNS', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    expect(await screen.findByTestId('cf-widget-zones')).toHaveTextContent('1 zone');
    expect(screen.getByTestId('cf-widget-ddns')).toHaveTextContent('203.0.113.7');
    expect(screen.getByText('Tunnels 0/1')).toHaveClass('text-hud-danger');
  });
});

describe('Workspace', () => {
  it('liste les enregistrements, filtre et ajoute un enregistrement A', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Enregistrements DNS' }));
    expect(await screen.findAllByTestId('cf-record-row')).toHaveLength(2);
    fireEvent.change(screen.getByLabelText('Filtrer par nom ou contenu'), { target: { value: 'spf1' } });
    expect(screen.getAllByTestId('cf-record-row')).toHaveLength(1);
    fireEvent.change(screen.getByLabelText('Filtrer par nom ou contenu'), { target: { value: '' } });
    const form = screen.getByRole('button', { name: 'Ajouter' }).closest('form') as HTMLElement;
    fireEvent.change(within(form).getByPlaceholderText('@ / nas'), { target: { value: 'nas' } });
    fireEvent.change(within(form).getAllByRole('textbox')[1], { target: { value: '192.0.2.10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ajouter' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/cloudflare/instances/a/zones/example.com/records', { method: 'POST', json: { type: 'A', name: 'nas', content: '192.0.2.10', ttl: 1, proxied: false } }));
  });
  it('suppression : confirmation obligatoire avant l\'appel', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Enregistrements DNS' }));
    const rows = await screen.findAllByTestId('cf-record-row');
    fireEvent.click(within(rows[0]).getByRole('button', { name: 'Supprimer' }));
    expect(apiFetch.mock.calls.some(([, o]) => o?.method === 'DELETE')).toBe(false);
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Supprimer' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(`/api/modules/cloudflare/instances/a/zones/example.com/records/${'1'.repeat(32)}`, { method: 'DELETE' }));
  });
  it('tunnels : statut affiché', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Tunnels' }));
    expect(await screen.findByTestId('cf-tunnel-row')).toHaveTextContent('hors ligne');
  });
});

describe('Analytics', () => {
  it('affiche le vrai code d\'erreur renvoyé par le serveur', async () => {
    const { ApiError } = await import('@ologicos/sdk');
    apiFetch.mockImplementation(async (url: string) => {
      if (url.endsWith('/latest')) return { snapshot: snap() };
      if (url.includes('/analytics')) throw new ApiError(400, 'cf_1004');
      return { ok: true };
    });
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Analytics' }));
    expect(await screen.findByTestId('cf-analytics-error')).toHaveTextContent('cf_1004');
  });
});

describe('Settings', () => {
  it('test de connexion : zones détectées ; jeton jamais pré-rempli ni renvoyé masqué', async () => {
    const { default: Settings } = await import('./Settings');
    const instance = { id: 'a', moduleId: 'cloudflare', name: 'P', enabled: true, status: 'ok', lastSeenAt: null, tags: [], createdAt: '', updatedAt: '', config: { apiToken: '********', accountId: '', pollingIntervalSec: 300 } } as never;
    render(<Settings moduleId="cloudflare" instance={instance} onClose={() => undefined} />);
    expect((document.querySelector('input[type="password"]') as HTMLInputElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Tester la connexion' }));
    expect(await screen.findByRole('status')).toHaveTextContent('2 zone(s) example.com, example.org');
    const call = apiFetch.mock.calls.find(([u]) => String(u).endsWith('/test-connection'));
    expect(JSON.stringify(call?.[1])).not.toContain('********');
  });
});
