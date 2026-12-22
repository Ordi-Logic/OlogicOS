import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import manifest from '../module.json';
import { applyView, fmtEta, fmtBytes, type Snapshot, type Torrent, type View } from './useQbit';

const H = (c: string) => c.repeat(40);
const tor = (over: Partial<Torrent> = {}): Torrent => ({
  hash: H('a'), name: 'Ubuntu ISO', size: 4 * 1024 ** 3, progress: 0.5, state: 'downloading', dlspeed: 2 * 1024 ** 2, upspeed: 0, eta: 600, ratio: 0.1, category: 'iso', tags: ['linux'],
  savePath: '/data/iso', numSeeds: 5, numLeechs: 2, numComplete: 50, numIncomplete: 8, addedOn: 1_700_000_000, completionOn: null, downloaded: 1, uploaded: 0, tracker: '', ...over,
});
const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  ts: '2026-01-01T00:00:00Z', status: 'ok',
  server: { dlSpeed: 2 * 1024 ** 2, upSpeed: 512 * 1024, dlData: 1, upData: 1, dlLimit: 0, upLimit: 0, altSpeed: false, connectionStatus: 'connected', dhtNodes: 40, freeSpace: 200 * 1024 ** 3, ratio: 1 },
  counts: { total: 3, downloading: 1, seeding: 1, completed: 1, paused: 1, active: 2, errored: 0, checking: 0 },
  torrents: [tor(), tor({ hash: H('b'), name: 'Film 4K', progress: 1, state: 'uploading', dlspeed: 0, upspeed: 512 * 1024, eta: null, category: 'films', tags: [], size: 9 * 1024 ** 3, ratio: 2 }), tor({ hash: H('c'), name: 'Série S01', state: 'pausedDL', dlspeed: 0, category: '', tags: [], size: 1024 ** 3, progress: 0.2 })],
  top: [{ hash: H('a'), name: 'Ubuntu ISO', progress: 0.5, dlspeed: 2 * 1024 ** 2, eta: 600 }],
  categories: { iso: '/data/iso', films: '/data/films' }, tags: ['linux'], ...over,
});
let snapshot = snap();
const apiFetch = vi.fn();
const openWs = vi.fn();

vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useModuleEvents: () => undefined,
  useAuthRole: () => true,
  useOpenWorkspace: () => openWs,
  useWorkspaceHandoff: () => undefined,
  InstancePicker: () => null,
  useInstances: () => ({ data: [{ id: 'a', name: 'qB-Main', enabled: true, status: 'ok', config: {} }, { id: 'b', name: 'qB-4K', enabled: true, status: 'ok', config: {} }] }),
}));

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:qbittorrent', fr, true, true);
  i18n.addResourceBundle('en', 'mod:qbittorrent', en, true, true);
  await i18n.changeLanguage('fr');
});

beforeEach(() => {
  snapshot = snap();
  apiFetch.mockReset(); openWs.mockReset();
  apiFetch.mockImplementation(async (url: string) => {
    if (url.endsWith('/latest')) return { snapshot };
    if (url.includes('/history')) return { samples: [{ ts: 'a', dl: 10, ul: 5 }, { ts: 'b', dl: 20, ul: 8 }] };
    if (url.endsWith('/properties')) return { kind: 'properties', data: { shareRatio: 0.1, totalSize: 1, totalDownloaded: 1, totalUploaded: 0, seeds: 5, seedsTotal: 50, peers: 2, peersTotal: 8, savePath: '/data/iso' } };
    if (url.endsWith('/trackers')) return { kind: 'trackers', data: [{ url: 'https://tracker.example', status: 'working', seeds: 5, peers: 7, message: '' }] };
    if (url.endsWith('/test-connection')) return { ok: true, version: 'v5.0.2', webApiVersion: '2.11.2' };
    if (url.endsWith('/toggle-alt-speed')) return { ok: true, altSpeed: true, snapshot: snap({ server: { ...snapshot.server, altSpeed: true } }) };
    return { ok: true, snapshot };
  });
});

const lastPost = (suffix: string) => apiFetch.mock.calls.filter((c) => String(c[0]).endsWith(suffix)).at(-1);

describe('locales & conventions', () => {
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
  it('chaque événement du manifeste est traduit (events.<nom>)', () => {
    const has = (path: string) => path.split('.').reduce<unknown>((a, k) => (a && typeof a === 'object' ? (a as Record<string, unknown>)[k] : undefined), (fr as { events: object }).events) !== undefined;
    for (const e of manifest.events) expect(has(e.replace(/^qbittorrent\./, '')), e).toBe(true);
  });
  it('outils MCP : préfixe, readOnly/destructive, pas de « dangerous »', () => {
    for (const tool of manifest.mcp.tools as Record<string, unknown>[]) { expect(String(tool.name)).toMatch(/^qbittorrent_/); expect('dangerous' in tool).toBe(false); }
    const ctl = (manifest.mcp.tools as Record<string, unknown>[]).find((x) => x.name === 'qbittorrent_control_torrents');
    expect(ctl?.destructive).toBe(true);
  });
});

describe('utilitaires', () => {
  it('formate octets et ETA', () => {
    expect(fmtBytes(1536, 'en')).toBe('1.5 KiB'); expect(fmtBytes(null, 'en')).toBe('—');
    expect([fmtEta(null), fmtEta(30), fmtEta(600), fmtEta(3900)]).toEqual(['∞', '30 s', '10 min', '1 h 05']);
  });
  it('filtre, recherche et tri', () => {
    const v: View = { filter: 'all', category: null, tag: null, search: '', sort: 'size', dir: 'desc' };
    const list = snapshot.torrents;
    expect(applyView(list, v).map((t) => t.name)).toEqual(['Film 4K', 'Ubuntu ISO', 'Série S01']);
    expect(applyView(list, { ...v, filter: 'downloading' }).map((t) => t.name)).toEqual(['Ubuntu ISO']);
    expect(applyView(list, { ...v, filter: 'completed' }).map((t) => t.name)).toEqual(['Film 4K']);
    expect(applyView(list, { ...v, filter: 'paused' }).map((t) => t.name)).toEqual(['Série S01']);
    expect(applyView(list, { ...v, category: '' }).map((t) => t.name)).toEqual(['Série S01']);
    expect(applyView(list, { ...v, tag: 'linux' }).map((t) => t.name)).toEqual(['Ubuntu ISO']);
    expect(applyView(list, { ...v, search: 'FILM' }).map((t) => t.name)).toEqual(['Film 4K']);
    expect(applyView(list, { ...v, sort: 'eta', dir: 'asc' })[0].name).toBe('Ubuntu ISO'); // ETA infinie en dernier
  });
});

describe('Widget', () => {
  it('affiche réseau, débits, espace libre, compteurs, top et bascule Turtle', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    expect(await screen.findByTestId('qbit-widget-network')).toHaveTextContent('Connecté');
    expect(screen.getByTestId('qbit-widget-speeds')).toHaveTextContent('2 MiB/s');
    expect(screen.getByTestId('qbit-widget-disk')).toHaveTextContent('200 GiB');
    expect(screen.getByTestId('qbit-widget-counts')).toHaveTextContent('1 en cours');
    expect(screen.getAllByTestId('qbit-widget-top')).toHaveLength(1);
    const btn = screen.getByTestId('qbit-turtle');
    expect(btn).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(btn);
    await waitFor(() => expect(lastPost('/transfer/toggle-alt-speed')?.[1]).toMatchObject({ method: 'POST', json: { enabled: true } }));
    await waitFor(() => expect(screen.getByTestId('qbit-turtle')).toHaveAttribute('aria-pressed', 'true'));
  });
  it('pare-feu et hors ligne', async () => {
    snapshot = snap({ server: { ...snapshot.server, connectionStatus: 'firewalled' } });
    const { default: Widget } = await import('./Widget');
    const { unmount } = render(<Widget instanceId="a" mode="single" />);
    expect(await screen.findByTestId('qbit-widget-network')).toHaveTextContent('Pare-feu');
    unmount();
    snapshot = snap({ status: 'down' });
    render(<Widget instanceId="a" mode="single" />);
    expect(await screen.findByTestId('qbit-widget-summary')).toHaveTextContent('hors ligne');
  });
  it('mode agrégé : une ligne par instance', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget mode="aggregate" instanceIds={['a', 'b']} />);
    await waitFor(() => expect(screen.getAllByTestId('qbit-row')).toHaveLength(2));
  });
});

describe('Workspace', () => {
  const setup = async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    await screen.findByTestId('qbit-table');
  };
  it('tableau, filtres, recherche, tri', async () => {
    await setup();
    expect(screen.getAllByTestId('qbit-row')).toHaveLength(3);
    fireEvent.click(within(screen.getByTestId('qbit-sidebar')).getByRole('button', { name: /En pause/ }));
    expect(screen.getAllByTestId('qbit-row')).toHaveLength(1);
    expect(screen.getByTestId('qbit-row')).toHaveTextContent('Série S01');
    fireEvent.click(within(screen.getByTestId('qbit-sidebar')).getByRole('button', { name: /Tous/, pressed: false }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'film' } });
    expect(screen.getAllByTestId('qbit-row')).toHaveLength(1);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('columnheader', { name: /Taille/ }));
    expect(screen.getAllByTestId('qbit-row')[0]).toHaveTextContent('Série S01');
    fireEvent.click(screen.getByRole('columnheader', { name: /Taille/ }));
    expect(screen.getAllByTestId('qbit-row')[0]).toHaveTextContent('Film 4K');
  });
  it('actions groupées : pause envoie les hashes sélectionnés', async () => {
    await setup();
    fireEvent.click(screen.getByRole('checkbox', { name: /Sélectionner Ubuntu ISO/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Sélectionner Film 4K/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(lastPost('/torrents/pause')?.[1]).toMatchObject({ json: { hashes: [H('a'), H('b')] } }));
  });
  it('suppression : confirmation simple sans fichiers, renforcée avec fichiers', async () => {
    await setup();
    fireEvent.click(screen.getByRole('checkbox', { name: /Sélectionner Ubuntu ISO/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Supprimer' }));
    const dlg = await screen.findByRole('dialog');
    fireEvent.click(within(dlg).getByRole('button', { name: 'Retirer le torrent' }));
    await waitFor(() => expect(lastPost('/torrents/delete')?.[1]).toMatchObject({ json: { hashes: [H('a')], deleteFiles: false } }));
    expect(lastPost('/torrents/delete')?.[1].json).not.toHaveProperty('confirm');
    // avec fichiers : bouton inactif tant que le mot-clé n'est pas saisi
    fireEvent.click(screen.getByRole('checkbox', { name: /Sélectionner Film 4K/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Supprimer' }));
    const d2 = await screen.findByRole('dialog');
    fireEvent.click(within(d2).getByRole('checkbox', { name: /fichiers/ }));
    const go = within(d2).getByRole('button', { name: 'Supprimer torrent et fichiers' });
    expect(go).toBeDisabled();
    fireEvent.change(within(d2).getByRole('textbox'), { target: { value: 'SUPPRIMER' } });
    expect(go).toBeEnabled();
    apiFetch.mockClear();
    fireEvent.click(go);
    await waitFor(() => expect(lastPost('/torrents/delete')?.[1]).toMatchObject({ json: { deleteFiles: true, confirm: true } }));
  });
  it('tiroir d\'inspection : onglets Général puis Trackers', async () => {
    await setup();
    fireEvent.click(screen.getAllByTestId('qbit-row')[0]);
    const ins = await screen.findByTestId('qbit-inspector');
    await waitFor(() => expect(within(ins).getByText('Ratio de partage')).toBeInTheDocument());
    fireEvent.click(within(ins).getByRole('tab', { name: 'Trackers' }));
    await waitFor(() => expect(within(ins).getByText('Fonctionne')).toBeInTheDocument());
    expect(within(ins).getByText('https://tracker.example')).toBeInTheDocument();
  });
  it('ajout : magnets envoyés avec catégorie, tags et pause', async () => {
    await setup();
    fireEvent.click(screen.getByRole('button', { name: /Ajouter un torrent/ }));
    const dlg = await screen.findByRole('dialog');
    const magnet = `magnet:?xt=urn:btih:${'a'.repeat(40)}`;
    fireEvent.change(within(dlg).getByRole('textbox', { name: /Liens magnet/ }), { target: { value: magnet } });
    fireEvent.change(within(dlg).getByRole('combobox', { name: 'Catégorie' }), { target: { value: 'films' } });
    fireEvent.change(within(dlg).getByRole('textbox', { name: 'Tags' }), { target: { value: 'a, b' } });
    fireEvent.click(within(dlg).getByRole('checkbox', { name: /pause/ }));
    fireEvent.click(within(dlg).getByRole('button', { name: 'Ajouter' }));
    await waitFor(() => expect(lastPost('/torrents/add')?.[1]).toMatchObject({ json: { urls: magnet, category: 'films', tags: ['a', 'b'], paused: true } }));
  });
  it('interrupteur Turtle de la barre supérieure', async () => {
    await setup();
    fireEvent.click(screen.getByTestId('qbit-turtle-switch'));
    await waitFor(() => expect(lastPost('/transfer/toggle-alt-speed')?.[1]).toMatchObject({ json: { enabled: true } }));
  });
});

describe('Settings', () => {
  it('valide, ne pré-remplit pas le mot de passe, teste la connexion', async () => {
    const { default: Settings } = await import('./Settings');
    const instance = { id: 'a', name: 'qB-Main', enabled: true, status: 'ok', config: { baseUrl: 'http://10.0.0.1:8080', username: 'admin', password: '********', pollingIntervalSec: 10, lowDiskThresholdGb: 20 } };
    render(<Settings moduleId="qbittorrent" instance={instance as never} onClose={() => undefined} />);
    expect(screen.getByLabelText('Mot de passe WebUI')).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: 'Tester la connexion' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('qBittorrent v5.0.2 (WebAPI 2.11.2)'));
    const body = lastPost('/test-connection')?.[1].json;
    expect(body).toMatchObject({ instanceId: 'a', baseUrl: 'http://10.0.0.1:8080', username: 'admin' });
    expect(body).not.toHaveProperty('password');
    fireEvent.change(screen.getByLabelText(/Intervalle de collecte/), { target: { value: '2' } });
    expect(screen.getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
  });
});
