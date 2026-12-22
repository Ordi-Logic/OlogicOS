import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import type { Session, Snapshot } from './useJellyfin';

const session = (over: Partial<Session> = {}): Session => ({
  id: 's1', user: 'alice', kind: 'movie', title: 'Dune', subtitle: null, code: null, year: 2021, quality: '4K', artId: 'a'.repeat(32),
  progressPct: 50, positionMs: 600_000, durationMs: 1_200_000, state: 'playing',
  device: { client: 'Jellyfin Web', name: 'Chrome', ip: '192.168.1.20', local: true },
  stream: { mode: 'directplay', hw: false, hwType: null, video: { decision: 'directplay', from: 'hevc', to: 'hevc' }, audio: { decision: 'directplay', from: 'eac3', to: 'eac3' }, mbps: 20, fps: null, reasons: [] }, ...over,
});
const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  ts: '2026-01-01T00:00:00Z', status: 'ok',
  server: { name: 'Jellyfin-Main', version: '10.10.3', os: 'Debian', architecture: 'X64', pendingRestart: false },
  update: { available: true, version: null },
  sessions: [
    session(),
    session({ id: 's2', user: 'bob', title: 'Severance', code: 'S01E04', subtitle: 'Pilot', quality: '1080p', artId: 'c'.repeat(32),
      stream: { mode: 'transcode-hw', hw: true, hwType: 'VAAPI', video: { decision: 'transcode', from: 'hevc', to: 'h264' }, audio: { decision: 'directplay', from: 'eac3', to: 'eac3' }, mbps: 8, fps: 47.9, reasons: [] },
      device: { client: 'Android', name: 'Pixel', ip: '84.1.2.3', local: false } }),
  ],
  counts: { total: 2, directPlay: 1, directStream: 0, transcodeHw: 1, transcodeCpu: 0, transcode: 1, paused: 0 },
  bandwidth: { totalMbps: 28, localMbps: 20, remoteMbps: 8 },
  library: { movies: 120, series: 30, episodes: 900, albums: 12, songs: 140, artists: null },
  folders: [{ id: 'e'.repeat(32), name: 'Films', type: 'movies', refreshing: false, progress: null }],
  tasks: [{ id: '1'.repeat(32), key: 'RefreshLibrary', name: 'Scan media library', category: 'Library', description: null, state: 'Idle', progress: null, important: true, last: { status: 'Completed', startedAt: null, endedAt: '2026-01-01T00:01:00Z' } }],
  recent: [{ id: '9'.repeat(32), kind: 'movie', title: 'Arrival', subtitle: null, code: null, year: 2016, quality: '4K', addedAt: null, artId: '9'.repeat(32) }],
  alerts: [], unavailable: [], ...over,
});
let snapshot = snap();
const apiFetch = vi.fn();

vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useModuleEvents: () => undefined,
  useAuthRole: () => true,
  InstancePicker: () => null,
  useInstances: () => ({ data: [{ id: 'a', name: 'Jellyfin-Main', enabled: true, status: 'ok', config: {} }, { id: 'b', name: 'Jellyfin-Remote', enabled: true, status: 'ok', config: {} }] }),
}));

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:jellyfin', fr, true, true);
  i18n.addResourceBundle('en', 'mod:jellyfin', en, true, true);
  await i18n.changeLanguage('fr');
});

beforeEach(() => {
  snapshot = snap();
  apiFetch.mockReset();
  apiFetch.mockImplementation(async (url: string) => {
    if (url.endsWith('/latest')) return { snapshot };
    if (url.includes('/image?')) return { dataUrl: 'data:image/png;base64,AAAA' };
    if (url.endsWith('/tasks')) return { tasks: snapshot.tasks };
    if (url.endsWith('/test-connection')) return { ok: true, serverName: 'Jellyfin-Main', version: '10.10.3', operatingSystem: 'Debian', updateAvailable: false };
    if (url.endsWith('/stop')) return { ok: true, snapshot: snap({ sessions: [session()], counts: { ...snapshot.counts, total: 1, transcodeHw: 0, transcode: 0 } }) };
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
  it('les clés dynamiques (modes, états, statuts, types, événements) existent', () => {
    for (const k of ['directplay', 'directstream', 'transcode-hw', 'transcode-cpu']) expect(fr.now.mode).toHaveProperty(k);
    for (const k of ['playing', 'paused']) expect(fr.now.state).toHaveProperty(k);
    for (const k of ['directplay', 'transcode']) expect(fr.now.decision).toHaveProperty(k);
    for (const k of ['Idle', 'Running', 'Cancelling']) expect(fr.tasks.state).toHaveProperty(k);
    for (const k of ['Completed', 'Failed', 'Cancelled', 'Aborted']) expect(fr.tasks.status).toHaveProperty(k);
    for (const k of ['movies', 'tvshows', 'music', 'mixed']) expect(fr.libraries.type).toHaveProperty(k);
    for (const k of ['AUTH', 'FORBIDDEN', 'TIMEOUT', 'CONNECT', 'TLS', 'invalid_input', 'token_required']) expect(fr.errors).toHaveProperty(k);
    for (const k of ['metrics', 'server.offline', 'server.recovered', 'transcode.high_load', 'transcode.recovered', 'update.available', 'session.stopped', 'action']) {
      expect(k.split('.').reduce<unknown>((a, p) => (a as Record<string, unknown>)?.[p], fr.events), k).toBeDefined();
    }
  });
});

describe('Widget', () => {
  it('instance unique : version, synthèse des flux, bande passante, lectures avec progression', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    expect(await screen.findByTestId('jellyfin-widget-summary')).toHaveTextContent('2 flux • 1 Direct Play / 1 Transcode HW');
    expect(screen.getByTestId('jellyfin-widget-version')).toHaveTextContent('10.10.3');
    expect(screen.getByTestId('jellyfin-widget-bandwidth')).toHaveTextContent('28 Mbps');
    const rows = screen.getAllByTestId('jellyfin-widget-session');
    expect(rows[1]).toHaveTextContent('Severance · S01E04');
    expect(within(rows[0]).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
  });
  it('limite à 3 lectures et indique le reste', async () => {
    snapshot = snap({ sessions: [1, 2, 3, 4, 5].map((n) => session({ id: `s${n}`, user: `u${n}` })), counts: { ...snap().counts, total: 5 } });
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    await waitFor(() => expect(screen.getAllByTestId('jellyfin-widget-session')).toHaveLength(3));
    expect(screen.getByText('+ 2 autre(s) lecture(s)')).toBeInTheDocument();
  });
  it('mode consolidé : une ligne par instance', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget mode="aggregate" />);
    expect(await screen.findAllByTestId('jellyfin-row')).toHaveLength(2);
  });
});

describe('Workspace', () => {
  it('en-tête : version + pastille de mise à jour, flux, bande passante, scan', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    expect(await screen.findByTestId('jellyfin-version')).toHaveTextContent('10.10.3');
    expect(screen.getByTestId('jellyfin-update-dot')).toBeInTheDocument();
    expect(screen.getByTestId('jellyfin-streams')).toHaveTextContent('2');
    expect(screen.getByTestId('jellyfin-bandwidth')).toHaveTextContent('28 Mbps');
    fireEvent.click(screen.getByRole('button', { name: 'Scanner les bibliothèques' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/jellyfin/instances/a/libraries/scan', { method: 'POST', json: {} }));
  });
  it('lectures : badges (HW avec type), jaquette data-URI, pause, message, arrêt', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    const cards = await screen.findAllByTestId('jellyfin-session');
    expect(cards.map((c) => within(c).getByTestId('jellyfin-mode').textContent)).toEqual(['DIRECT PLAY', 'TRANSCODE HW (VAAPI)']);
    await waitFor(() => expect(within(cards[0]).getByRole('img')).toHaveAttribute('src', 'data:image/png;base64,AAAA'));
    fireEvent.click(within(cards[0]).getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/jellyfin/instances/a/sessions/s1/pause', { method: 'POST', json: {} }));
    fireEvent.click(within(cards[1]).getByRole('button', { name: 'Envoyer un message' }));
    let dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Message'), { target: { value: 'Bonjour' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Envoyer' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/jellyfin/instances/a/sessions/s2/message', { method: 'POST', json: { text: 'Bonjour', timeoutMs: 8000 } }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(within(screen.getAllByTestId('jellyfin-session')[1]).getByRole('button', { name: 'Arrêter le flux' }));
    dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Maintenance' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Arrêter' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/jellyfin/instances/a/sessions/s2/stop', { method: 'POST', json: { message: 'Maintenance' } }));
    await waitFor(() => expect(screen.getAllByTestId('jellyfin-session')).toHaveLength(1));
  });
  it('bibliothèques : compteurs, dossiers, ajouts récents', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Bibliothèques & ajouts récents' }));
    expect(await screen.findByTestId('jellyfin-count-movies')).toHaveTextContent(/120/);
    expect(screen.getByTestId('jellyfin-count-albums')).toHaveTextContent('12');
    expect(screen.getByTestId('jellyfin-folder')).toHaveTextContent('Films');
    expect(screen.getByTestId('jellyfin-recent')).toHaveTextContent('Arrival');
  });
  it('tâches planifiées : dernière exécution et Exécuter maintenant', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Tâches planifiées & maintenance' }));
    const task = await screen.findByTestId('jellyfin-task');
    expect(task).toHaveTextContent('Scan media library'); expect(task).toHaveTextContent('Terminée');
    fireEvent.click(within(task).getByRole('button', { name: /Exécuter maintenant/ }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(`/api/modules/jellyfin/instances/a/tasks/${'1'.repeat(32)}/run`, { method: 'POST', json: {} }));
  });
});

describe('Settings', () => {
  it('test de connexion : nom, version, OS ; clé jamais pré-remplie ni renvoyée masquée', async () => {
    const { default: Settings } = await import('./Settings');
    const instance = { id: 'a', moduleId: 'jellyfin', name: 'J', enabled: true, status: 'ok', lastSeenAt: null, tags: [], createdAt: '', updatedAt: '', config: { baseUrl: 'http://10.0.0.1:8096', apiKey: '********', pollingIntervalSec: 15 } } as never;
    render(<Settings moduleId="jellyfin" instance={instance} onClose={() => undefined} />);
    expect((document.querySelector('input[type="password"]') as HTMLInputElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Tester la connexion' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Jellyfin-Main — Jellyfin 10.10.3 (Debian) · Mise à jour : aucune');
    const call = apiFetch.mock.calls.find(([u]) => String(u).endsWith('/test-connection'));
    expect(JSON.stringify(call?.[1])).not.toContain('********');
  });
});
