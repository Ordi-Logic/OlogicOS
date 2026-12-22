import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import type { Snapshot } from './useAdguard';

const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  ts: '2026-01-01T00:00:00Z', status: 'ok', version: 'v0.107.52', running: true, protection: { enabled: true, pausedUntil: null },
  kpi: { queries: 12345, blocked: 2469, filtered: 2400, malware: 40, parental: 29, blockedPct: 20, avgMs: 12.3 },
  series: { queries: [1, 5, 3, 8], blocked: [0, 1, 1, 2] },
  top: { domains: [{ name: 'a.example', count: 50 }], blocked: [{ name: 'ads.example', count: 30 }], clients: [{ name: '192.168.1.10', count: 20 }], upstreams: [{ name: '1.1.1.1:53', count: 10, avgMs: 20 }] },
  filters: { enabled: true, rulesTotal: 1500, userRulesCount: 1, lists: [] }, alerts: [], unavailable: [], ...over,
});
let snapshot = snap();
const apiFetch = vi.fn();

vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useModuleEvents: () => undefined,
  useAuthRole: () => true,
  InstancePicker: () => null,
  useInstances: () => ({ data: [{ id: 'a', name: 'AdGuard-Primary', enabled: true, status: 'ok', config: {} }, { id: 'b', name: 'AdGuard-Secondary', enabled: true, status: 'ok', config: {} }] }),
}));

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:adguard-home', fr, true, true);
  i18n.addResourceBundle('en', 'mod:adguard-home', en, true, true);
  await i18n.changeLanguage('fr');
});

beforeEach(() => {
  snapshot = snap();
  apiFetch.mockReset();
  apiFetch.mockImplementation(async (url: string, opts?: { method?: string; json?: unknown }) => {
    if (url.endsWith('/latest')) return { snapshot };
    if (url.endsWith('/protection')) return { snapshot: snap({ protection: { enabled: false, pausedUntil: new Date(Date.now() + 300_000).toISOString() } }) };
    if (url.includes('/querylog')) return { oldest: null, entries: [
      { time: '2026-01-01T10:00:00Z', domain: 'ads.example', qtype: 'A', client: '192.168.1.10', clientName: 'laptop', state: 'blocked', reason: 'FilteredBlackList', rule: '||ads.example^', upstream: null, ms: 0.5 },
      { time: '2026-01-01T09:00:00Z', domain: 'ok.example', qtype: 'A', client: '192.168.1.11', clientName: null, state: 'cache', reason: '', rule: null, upstream: null, ms: 0 },
    ] };
    if (url.endsWith('/rules')) return { rule: '@@||ads.example^', changed: true };
    if (url.endsWith('/rewrites') && !opts?.method) return { rewrites: [{ domain: '*.homelab.local', answer: '192.168.10.20', enabled: true }] };
    if (url.endsWith('/rewrites/sync')) return { ok: true, results: [{ instanceId: 'b', name: 'AdGuard-Secondary', ok: true, changed: true }] };
    if (url.endsWith('/filters')) return { lists: [{ id: '1', name: 'AdGuard DNS filter', url: 'https://f/x.txt', kind: 'block', enabled: true, rulesCount: 1000, lastUpdated: '2020-01-01T00:00:00Z', stale: true }] };
    if (url.endsWith('/user-rules')) return { rules: ['||a.com^'] };
    if (url.endsWith('/blocked-services')) return { services: [{ id: 'youtube', name: 'YouTube', blocked: true }] };
    if (url.endsWith('/test-connection')) return { ok: true, version: 'v0.107.52', protectionEnabled: true, dnsPort: 53 };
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
    for (const file of walk(__dirname)) for (const m of readFileSync(file, 'utf8').matchAll(/\bt\(\s*'([A-Za-z0-9_.-]+)'/g)) if (!has(fr, m[1])) missing.push(`${file}: ${m[1]}`);
    expect(missing).toEqual([]);
  });
  it('les clés dynamiques (pause, états, types, erreurs, événements) existent', () => {
    for (const k of ['60', '300', '900', '3600', 'indefinite']) expect(fr.pause).toHaveProperty(k);
    for (const k of ['allowed', 'blocked', 'rewritten', 'cache']) expect(fr.querylog.states).toHaveProperty(k);
    for (const k of ['block', 'allow']) { expect(fr.filters.kinds).toHaveProperty(k); expect(fr.querylog.confirm).toHaveProperty(k); expect(fr.querylog.confirmText).toHaveProperty(k); }
    for (const k of ['metrics', 'down', 'recovered', 'protection-paused-long', 'protection-recovered', 'filter-outdated', 'filter-recovered', 'rewrite-changed', 'rule-changed', 'action']) expect(fr.events).toHaveProperty(k);
  });
});

describe('Widget', () => {
  it('instance unique : protection, requêtes, % bloqué, latence', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    expect(await screen.findByTestId('adguard-widget-queries')).toHaveTextContent(/12\s?345/);
    expect(screen.getByTestId('adguard-widget-protection')).toHaveTextContent('Protection active');
    expect(screen.getByRole('meter', { name: 'Part bloquée' })).toHaveAttribute('aria-valuenow', '20');
    expect(screen.getByTestId('adguard-widget-latency')).toHaveTextContent('12.3 ms');
  });
  it('« Pause 5 min » envoie la bonne durée et affiche le compte à rebours', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Pause 5 min' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/adguard-home/instances/a/protection', { method: 'POST', json: { enabled: false, durationSec: 300 } }));
    // L'état se met à jour après le POST : on attend le texte au lieu de le lire une seule fois (course sinon).
    await waitFor(() => expect(screen.getByTestId('adguard-widget-protection')).toHaveTextContent(/reprise dans [45]:\d\d/));
    expect(await screen.findByRole('button', { name: 'Réactiver' })).toBeInTheDocument();
  });
  it('mode consolidé : une ligne par instance', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget mode="aggregate" />);
    expect(await screen.findAllByTestId('adguard-row')).toHaveLength(2);
  });
});

describe('Workspace', () => {
  it('tableau de bord : KPI, graphique et tops', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    expect(await screen.findByTestId('adguard-kpi-blocked')).toHaveTextContent(/2\s?469 \(20 %\)/);
    expect(screen.getByTestId('adguard-kpi-latency')).toHaveTextContent('12.3 ms');
    expect(screen.getByTestId('adguard-chart')).toBeInTheDocument();
    expect(within(screen.getByTestId('adguard-top-blocked')).getByText('ads.example')).toBeInTheDocument();
    expect(screen.getByTestId('adguard-version')).toHaveTextContent('v0.107.52');
  });
  it('journal : badges de statut et exception en un clic avec confirmation', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Journal des requêtes' }));
    const rows = await screen.findAllByTestId('adguard-log-row');
    expect(rows.map((r) => within(r).getByTestId('adguard-log-state').textContent)).toEqual(['Bloqué', 'Cache']);
    fireEvent.click(within(rows[0]).getByRole('button', { name: 'Autoriser' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Autoriser' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/adguard-home/instances/a/rules', { method: 'POST', json: { domain: 'ads.example', kind: 'allow' } }));
    expect(await screen.findByRole('status')).toHaveTextContent('@@||ads.example^');
  });
  it('journal : le filtre « Bloquées » interroge le serveur', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Journal des requêtes' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Bloquées' }));
    await waitFor(() => expect(apiFetch.mock.calls.some(([u]) => String(u).includes('/querylog?status=blocked'))).toBe(true));
  });
  it('réécritures : synchronisation vers les autres instances après confirmation', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Réécritures DNS' }));
    expect(await screen.findByText('*.homelab.local')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Synchroniser sur toutes les instances' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Synchroniser sur toutes les instances' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/adguard-home/rewrites/sync', { method: 'POST', json: { domain: '*.homelab.local', answer: '192.168.10.20', targetIds: ['b'], mode: 'upsert' } }));
    expect(await screen.findByTestId('adguard-sync-report')).toHaveTextContent('AdGuard-Secondary — synchronisée');
  });
  it('listes : liste périmée signalée, règles et services affichés', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Listes & règles' }));
    expect(await screen.findByTestId('adguard-list-row')).toHaveTextContent('périmée');
    expect(screen.getByRole('textbox', { name: 'Règles personnalisées' })).toHaveValue('||a.com^');
    expect(within(screen.getByTestId('adguard-services')).getByRole('switch', { name: 'YouTube' })).toBeChecked();
  });
});

describe('Settings', () => {
  it('test de connexion : version détectée ; mot de passe jamais pré-rempli', async () => {
    const { default: Settings } = await import('./Settings');
    const instance = { id: 'a', moduleId: 'adguard-home', name: 'P', enabled: true, status: 'ok', lastSeenAt: null, tags: [], createdAt: '', updatedAt: '', config: { baseUrl: 'http://10.0.0.1:3000', username: 'admin', password: '********', pollingIntervalSec: 15 } } as never;
    render(<Settings moduleId="adguard-home" instance={instance} onClose={() => undefined} />);
    expect((document.querySelector('input[type="password"]') as HTMLInputElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Tester la connexion' }));
    expect(await screen.findByRole('status')).toHaveTextContent('AdGuard Home v0.107.52');
    const call = apiFetch.mock.calls.find(([u]) => String(u).endsWith('/test-connection'));
    expect(JSON.stringify(call?.[1])).not.toContain('********');
  });
});
