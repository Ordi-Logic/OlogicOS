import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import type { Session, Snapshot } from './usePlex';

const session = (over: Partial<Session> = {}): Session => ({
  id: 's1', key: '1', user: 'alice', kind: 'movie', title: 'Dune', subtitle: null, code: null, year: 2021, quality: '4K HDR', thumb: '/library/metadata/1/thumb/9',
  progressPct: 50, positionMs: 600_000, durationMs: 1_200_000, state: 'playing',
  device: { product: 'Plex Web', platform: 'Chrome', title: null, ip: '192.168.1.20', local: true },
  stream: { mode: 'directplay', hw: false, video: { decision: 'directplay', from: 'hevc', to: 'hevc' }, audio: { decision: 'directplay', from: 'eac3', to: 'eac3' }, mbps: 20, speed: null }, ...over,
});
const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  ts: '2026-01-01T00:00:00Z', status: 'ok',
  server: { name: 'Plex-Main', version: '1.40.0.7998-c29d4c0c8', platform: 'Linux', platformVersion: null, plexPass: true, remoteAccess: true, signedIn: true },
  update: { available: true, version: '1.41.0.1' },
  sessions: [session(), session({ id: 's2', user: 'bob', title: 'Severance', code: 'S01E04', subtitle: 'Pilot', quality: '1080p', stream: { mode: 'transcode-hw', hw: true, video: { decision: 'transcode', from: 'hevc', to: 'h264' }, audio: { decision: 'copy', from: 'eac3', to: 'eac3' }, mbps: 8, speed: 2 }, device: { product: 'Android', platform: 'Android', title: null, ip: '84.1.2.3', local: false } })],
  counts: { total: 2, directPlay: 1, directStream: 0, transcodeHw: 1, transcodeCpu: 0, transcode: 1, paused: 0 },
  bandwidth: { totalMbps: 28, localMbps: 20, remoteMbps: 8 },
  libraries: [{ id: '1', title: 'Films', type: 'movie', count: 120, episodes: null, refreshing: false, scannedAt: '2026-01-01T00:00:00Z' }],
  recent: [{ id: '9', kind: 'movie', title: 'Arrival', subtitle: null, code: null, year: 2016, quality: '4K', addedAt: null, thumb: '/library/metadata/9/thumb/1' }],
  resources: { hostCpu: 12, hostMem: 40, procCpu: 3, procMem: 5 }, alerts: [], unavailable: [], ...over,
});
let snapshot = snap();
const apiFetch = vi.fn();

vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useModuleEvents: () => undefined,
  useAuthRole: () => true,
  InstancePicker: () => null,
  useInstances: () => ({ data: [{ id: 'a', name: 'Plex-Main', enabled: true, status: 'ok', config: {} }, { id: 'b', name: 'Plex-Backup', enabled: true, status: 'ok', config: {} }] }),
}));

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:plex', fr, true, true);
  i18n.addResourceBundle('en', 'mod:plex', en, true, true);
  await i18n.changeLanguage('fr');
});

beforeEach(() => {
  snapshot = snap();
  apiFetch.mockReset();
  apiFetch.mockImplementation(async (url: string) => {
    if (url.endsWith('/latest')) return { snapshot };
    if (url.includes('/art?')) return { dataUrl: 'data:image/png;base64,AAAA' };
    if (url.includes('/history')) return { samples: [{ ts: 'a', streams: 1, transcodes: 0, mbps: 5, localMbps: 5, remoteMbps: 0, cpu: 10, mem: 40, procCpu: 2, procMem: 4 }, { ts: 'b', streams: 2, transcodes: 1, mbps: 28, localMbps: 20, remoteMbps: 8, cpu: 20, mem: 41, procCpu: 3, procMem: 5 }] };
    if (url.endsWith('/butler')) return { tasks: [{ name: 'BackupDatabase', title: 'Sauvegarde de la base', description: 'd', interval: 3, enabled: true }] };
    if (url.endsWith('/test-connection')) return { ok: true, friendlyName: 'Plex-Main', version: '1.40.0', platform: 'Linux', plexPass: true };
    if (url.endsWith('/terminate')) return { ok: true, snapshot: snap({ sessions: [session()], counts: { ...snapshot.counts, total: 1, transcodeHw: 0, transcode: 0 } }) };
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
  it('les clés dynamiques (modes, états, types, événements) existent', () => {
    for (const k of ['directplay', 'directstream', 'transcode-hw', 'transcode-cpu']) expect(fr.now.mode).toHaveProperty(k);
    for (const k of ['playing', 'paused', 'buffering']) expect(fr.now.state).toHaveProperty(k);
    for (const k of ['movie', 'show', 'artist', 'photo']) expect(fr.libraries.type).toHaveProperty(k);
    for (const k of ['AUTH', 'TIMEOUT', 'CONNECT', 'TLS', 'invalid_input', 'token_required']) expect(fr.errors).toHaveProperty(k);
    for (const k of ['metrics', 'server.offline', 'server.recovered', 'transcode.high_load', 'transcode.recovered', 'update.available', 'session.terminated', 'action']) {
      expect(k.split('.').reduce<unknown>((a, p) => (a as Record<string, unknown>)?.[p], fr.events), k).toBeDefined();
    }
  });
});

describe('Widget', () => {
  it('instance unique : synthèse des flux, bande passante et liste des lectures', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    expect(await screen.findByTestId('plex-widget-summary')).toHaveTextContent('2 flux • 1 Direct Play / 1 Transcode HW');
    expect(screen.getByTestId('plex-widget-bandwidth')).toHaveTextContent('28 Mbps');
    const rows = screen.getAllByTestId('plex-widget-session');
    expect(rows).toHaveLength(2);
    expect(rows[1]).toHaveTextContent('bob'); expect(rows[1]).toHaveTextContent('Severance · S01E04');
    expect(within(rows[0]).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
  });
  it('mode consolidé : une ligne par instance', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget mode="aggregate" />);
    expect(await screen.findAllByTestId('plex-row')).toHaveLength(2);
  });
});

describe('Workspace', () => {
  it('en-tête : version avec pastille de mise à jour, bande passante, Tout scanner', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    expect(await screen.findByTestId('plex-version')).toHaveTextContent('1.40.0.7998');
    expect(screen.getByTestId('plex-update-dot')).toBeInTheDocument();
    expect(screen.getByTestId('plex-bandwidth')).toHaveTextContent('28 Mbps');
    fireEvent.click(screen.getByRole('button', { name: 'Tout scanner' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/plex/instances/a/libraries/all/scan', { method: 'POST', json: {} }));
  });
  it('lectures en direct : badges de mode, jaquette via data-URI, arrêt avec message', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    const cards = await screen.findAllByTestId('plex-session');
    expect(cards.map((c) => within(c).getByTestId('plex-mode').textContent)).toEqual(['DIRECT PLAY', 'TRANSCODE HW']);
    expect(within(cards[1]).getByTestId('plex-mode').className).toContain('text-hud-warn');
    await waitFor(() => expect(within(cards[0]).getByRole('img')).toHaveAttribute('src', 'data:image/png;base64,AAAA'));
    fireEvent.click(within(cards[1]).getByRole('button', { name: 'Arrêter le flux' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Maintenance serveur en cours' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Arrêter' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/plex/instances/a/sessions/s2/terminate', { method: 'POST', json: { reason: 'Maintenance serveur en cours' } }));
    expect(await screen.findByRole('status')).toHaveTextContent('Flux arrêté.');
    await waitFor(() => expect(screen.getAllByTestId('plex-session')).toHaveLength(1));
  });
  it('bibliothèques : compteurs, scan ciblé, ajouts récents', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Bibliothèques & ajouts' }));
    const lib = await screen.findByTestId('plex-library');
    expect(within(lib).getByTestId('plex-library-count')).toHaveTextContent(/120/);
    fireEvent.click(within(lib).getByRole('button', { name: 'Scanner' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/plex/instances/a/libraries/1/scan', { method: 'POST', json: {} }));
    expect(screen.getByTestId('plex-recent')).toHaveTextContent('Arrival');
  });
  it('maintenance : optimisation après confirmation, tâches planifiées', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Maintenance & outils' }));
    expect(await screen.findByTestId('plex-task')).toHaveTextContent('Sauvegarde de la base');
    fireEvent.click(screen.getAllByRole('button', { name: 'Lancer' })[0]);
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Lancer' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/plex/instances/a/optimize', { method: 'POST', json: {} }));
  });
  it('statistiques : CPU/RAM Plex et réseau local vs distant', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Historique & bande passante' }));
    expect(await screen.findByTestId('plex-stats')).toHaveTextContent('CPU Plex');
    expect(screen.getByRole('meter', { name: 'Distant' })).toHaveAttribute('aria-valuenow', '29');
  });
});

describe('Settings', () => {
  it('test de connexion : nom, version, Plex Pass ; jeton jamais pré-rempli ni renvoyé masqué', async () => {
    const { default: Settings } = await import('./Settings');
    const instance = { id: 'a', moduleId: 'plex', name: 'P', enabled: true, status: 'ok', lastSeenAt: null, tags: [], createdAt: '', updatedAt: '', config: { baseUrl: 'http://10.0.0.1:32400', plexToken: '********', pollingIntervalSec: 15 } } as never;
    render(<Settings moduleId="plex" instance={instance} onClose={() => undefined} />);
    expect((document.querySelector('input[type="password"]') as HTMLInputElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Tester la connexion' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Plex-Main — Plex 1.40.0 (Linux) · Plex Pass : oui');
    const call = apiFetch.mock.calls.find(([u]) => String(u).endsWith('/test-connection'));
    expect(JSON.stringify(call?.[1])).not.toContain('********');
  });
});
