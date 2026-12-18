import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import { parseQuick, envOf } from './api';

const apiFetch = vi.fn();
const sendModuleMessage = vi.fn();
const openWorkspace = vi.fn();
const writes: string[] = [];
const termInstances: { emitData: (d: string) => void }[] = [];

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80; rows = 24; options: Record<string, unknown> = {}; dataCb: (d: string) => void = () => {};
    constructor() { termInstances.push({ emitData: (d) => this.dataCb(d) }); }
    loadAddon() {} open() {} focus() {} dispose() {} write(d: unknown) { writes.push(String(d)); }
    attachCustomKeyEventHandler() {} onData(cb: (d: string) => void) { this.dataCb = cb; return { dispose() {} }; }
  },
}));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }));
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class { findNext() {} findPrevious() {} } }));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));
vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  sendModuleMessage: (...a: unknown[]) => sendModuleMessage(...a),
  useOpenWorkspace: () => openWorkspace,
  useAuthRole: () => true,
  useModuleEvents: () => {},
  useUserEvents: () => {},
  useWorkspaceHandoff: () => {},
  useInstances: () => ({ data: [{ id: 'i1', name: 'Bastion local', enabled: true }, { id: 'i2', name: 'Bastion site A', enabled: true, satelliteId: 's1' }] }),
}));

const flat = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? flat(v as object, `${p}${k}.`) : [`${p}${k.replace(/_(one|other)$/, '')}`]));
const TARGETS = [
  { id: 'linux-host-monitor:a1', sourceModule: 'linux-host-monitor', sourceInstanceId: 'a1', name: 'web01', host: '10.0.0.5', port: 22, username: 'mon', osType: 'linux', group: null, environment: null },
  { id: 'network-devices:b2', sourceModule: 'network-devices', sourceInstanceId: 'b2', name: 'sw-core', host: '10.0.0.2', port: 22, username: 'admin', osType: 'cisco-ios', group: null, environment: null },
  { id: 'ssh-bastion:c3', sourceModule: 'ssh-bastion', sourceInstanceId: 'c3', name: 'db-prod', host: '10.0.0.30', port: 22, username: 'root', osType: 'linux', group: 'VMs', environment: 'prod' },
];

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:ssh-bastion', fr, true, true);
  i18n.addResourceBundle('en', 'mod:ssh-bastion', en, true, true);
  await i18n.changeLanguage('fr');
});
beforeEach(() => {
  apiFetch.mockReset(); sendModuleMessage.mockReset(); openWorkspace.mockReset(); writes.length = 0; termInstances.length = 0;
  let n = 0;
  sendModuleMessage.mockImplementation(async (_m: string, type: string) => (type === 'ssh-bastion.open' ? { ok: true, sessionId: `s${++n}`, osType: 'linux' } : { ok: true }));
  apiFetch.mockImplementation(async (url: string) => {
    if (url.endsWith('/targets')) return { targets: TARGETS };
    if (url.endsWith('/prefs')) return { favorites: ['linux-host-monitor:a1'], recents: [] };
    if (url.endsWith('/snippets')) return { snippets: [{ id: 'seed-1', env: 'linux', title: 'Ports', command: 'ss -tulpn', runDirect: true }] };
    if (url.includes('/sessions')) return { sessions: [{ sessionId: 's1', targetName: 'web01', targetHost: 'h', startedAt: 'x' }] };
    return {};
  });
});

describe('i18n', () => {
  it('FR et EN ont exactement les mêmes clés', () => { expect(flat(fr).sort()).toEqual(flat(en).sort()); });
  it('toutes les clés utilisées par les composants existent', () => {
    const files = import.meta.glob(['./*.tsx', '!./*.test.tsx'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    const used = new Set<string>();
    for (const src of Object.values(files)) for (const m of src.matchAll(/\bt\('([a-zA-Z0-9_.-]+)'/g)) used.add(m[1]);
    const have = new Set(flat(fr));
    expect(used.size).toBeGreaterThan(40);
    expect([...used].filter((k) => !have.has(k))).toEqual([]);
  });
});

describe('utilitaires', () => {
  it('parseQuick', () => {
    expect(parseQuick('root@10.0.0.1:2222')).toEqual({ username: 'root', host: '10.0.0.1', port: 2222 });
    expect(parseQuick('u@h')).toEqual({ username: 'u', host: 'h', port: 22 });
    expect(parseQuick('pas valide')).toBeNull();
    expect(parseQuick('u@h:99999')).toBeNull();
  });
  it('criticité : prod > réseau > dev', () => {
    expect(envOf({ environment: 'prod', osType: 'cisco-ios' })).toBe('prod');
    expect(envOf({ osType: 'cisco-ios' })).toBe('network');
    expect(envOf({ osType: 'linux' })).toBe('dev');
  });
});

describe('Widget', () => {
  it('compteur de sessions, hôtes récents et connexion en un clic', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget mode="single" instanceId="i1" />);
    await waitFor(() => expect(screen.getByTestId('ssh-session-count').textContent).toBe('1'));
    fireEvent.click(await screen.findByLabelText('Connecter web01'));
    expect(openWorkspace).toHaveBeenCalledWith('ssh-bastion', { instanceId: 'i1', prompt: 'target:linux-host-monitor:a1' });
  });
  it('saisie rapide invalide refusée, valide transmise', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget mode="single" instanceId="i1" />);
    const input = screen.getByLabelText('Connexion rapide');
    fireEvent.change(input, { target: { value: 'oups' } });
    fireEvent.click(screen.getByText('Ouvrir'));
    expect(screen.getByRole('alert')).toBeTruthy(); expect(openWorkspace).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'root@10.0.0.9:22' } });
    fireEvent.click(screen.getByText('Ouvrir'));
    expect(openWorkspace).toHaveBeenCalledWith('ssh-bastion', { instanceId: 'i1', prompt: 'quick:root@10.0.0.9:22' });
  });
});

describe('Workspace', () => {
  const setup = async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    await screen.findAllByTestId('ssh-target');
  };
  it('arbre des cibles par source, filtre, double-clic ouvre un onglet coloré', async () => {
    await setup();
    expect(screen.getAllByTestId('ssh-target').length).toBe(4); // web01 apparaît aussi dans Favoris
    fireEvent.change(screen.getByLabelText('Filtrer les machines'), { target: { value: 'sw-core' } });
    expect(screen.getAllByTestId('ssh-target').length).toBe(1);
    fireEvent.doubleClick(screen.getByTestId('ssh-target'));
    await waitFor(() => expect(sendModuleMessage).toHaveBeenCalledWith('ssh-bastion', 'ssh-bastion.open', expect.objectContaining({ targetId: 'network-devices:b2', autoLogin: true })));
    const tab = await screen.findByTestId('ssh-tab');
    expect(tab.getAttribute('data-env')).toBe('network');
  });
  it('un onglet de production est signalé', async () => {
    await setup();
    fireEvent.change(screen.getByLabelText('Filtrer les machines'), { target: { value: 'db-prod' } });
    fireEvent.doubleClick(screen.getByTestId('ssh-target'));
    const tab = await screen.findByTestId('ssh-tab');
    expect(tab.getAttribute('data-env')).toBe('prod'); expect(tab.textContent).toContain('Production');
  });
  it('diffusion : confirmation, bandeau, frappe envoyée à tous les onglets cochés', async () => {
    await setup();
    for (const q of ['web01', 'sw-core']) {
      fireEvent.change(screen.getByLabelText('Filtrer les machines'), { target: { value: q } });
      fireEvent.doubleClick(screen.getAllByTestId('ssh-target')[0]);
      await waitFor(() => expect(termInstances.length).toBeGreaterThan(q === 'web01' ? 0 : 1));
    }
    await waitFor(() => expect(screen.getAllByTestId('ssh-tab').length).toBe(2));
    await waitFor(() => expect(sendModuleMessage.mock.calls.filter((c) => c[1] === 'ssh-bastion.open').length).toBe(2));
    expect(screen.queryByTestId('ssh-broadcast-banner')).toBeNull();
    fireEvent.click(screen.getByTestId('ssh-broadcast'));
    fireEvent.click(screen.getByTestId('ssh-broadcast-confirm'));
    expect(screen.getByTestId('ssh-broadcast-banner').textContent).toContain('1 onglet');
    for (const box of screen.getAllByRole('checkbox')) if (!(box as HTMLInputElement).checked) fireEvent.click(box);
    expect(screen.getByTestId('ssh-broadcast-banner').textContent).toContain('2 onglet');
    sendModuleMessage.mockClear();
    termInstances[0].emitData('ls\r');
    await waitFor(() => expect(sendModuleMessage.mock.calls.filter((c) => c[1] === 'ssh-bastion.input').length).toBe(2));
    // désactivée : retour à un seul onglet visé
    fireEvent.click(screen.getByTestId('ssh-broadcast'));
    expect(screen.queryByTestId('ssh-broadcast-banner')).toBeNull();
    sendModuleMessage.mockClear();
    termInstances[0].emitData('x');
    await waitFor(() => expect(sendModuleMessage.mock.calls.filter((c) => c[1] === 'ssh-bastion.input').length).toBe(1));
  });
  it('snippet inséré dans le terminal actif', async () => {
    await setup();
    fireEvent.doubleClick(screen.getAllByTestId('ssh-target')[0]);
    await waitFor(() => expect(sendModuleMessage.mock.calls.some((c) => c[1] === 'ssh-bastion.open')).toBe(true));
    await waitFor(() => expect(sendModuleMessage.mock.results.length).toBeGreaterThan(0));
    await screen.findByText('Ports');
    await new Promise((r) => setTimeout(r, 20)); // sessionId reçu
    fireEvent.click(screen.getByTestId('ssh-snippet-insert'));
    await waitFor(() => expect(sendModuleMessage).toHaveBeenCalledWith('ssh-bastion', 'ssh-bastion.input', { sessionId: 's1', data: 'ss -tulpn' }));
  });
  it('connexion ad hoc : empreinte à confirmer avant l\'ouverture', async () => {
    apiFetch.mockImplementation(async (url: string) => (url.endsWith('/hostkey') ? { sha256: 'SHA256:zzz' } : url.endsWith('/targets') ? { targets: TARGETS } : url.endsWith('/prefs') ? { favorites: [], recents: [] } : { snippets: [] }));
    await setup();
    fireEvent.click(screen.getByTestId('ssh-quick-open'));
    fireEvent.change(screen.getByLabelText('Destination (utilisateur@hôte:port)'), { target: { value: 'bob@192.168.1.50' } });
    fireEvent.change(screen.getAllByLabelText('Mot de passe').at(-1)!, { target: { value: 'pw' } });
    fireEvent.click(screen.getByText("Vérifier la clé d'hôte"));
    expect((await screen.findByTestId('ssh-fp')).textContent).toContain('SHA256:zzz');
    expect(sendModuleMessage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Faire confiance et se connecter'));
    await waitFor(() => expect(sendModuleMessage).toHaveBeenCalledWith('ssh-bastion', 'ssh-bastion.open', expect.objectContaining({ adhoc: expect.objectContaining({ host: '192.168.1.50', username: 'bob', hostKeySha256: 'SHA256:zzz', password: 'pw' }) })));
  });
  it('connexion ad hoc depuis un satellite : empreinte lue et connexion ouverte depuis le site choisi', async () => {
    apiFetch.mockImplementation(async (url: string) => (url.endsWith('/hostkey') ? { sha256: 'SHA256:zzz' } : url.endsWith('/targets') ? { targets: TARGETS } : url.endsWith('/prefs') ? { favorites: [], recents: [] } : { snippets: [] }));
    await setup();
    fireEvent.click(screen.getByTestId('ssh-quick-open'));
    fireEvent.change(screen.getByLabelText('Destination (utilisateur@hôte:port)'), { target: { value: 'bob@192.168.1.50' } });
    fireEvent.change(screen.getAllByLabelText('Mot de passe').at(-1)!, { target: { value: 'pw' } });
    const from = screen.getByLabelText('Exécuter depuis');
    expect(within(from).getAllByRole('option').map((o) => o.textContent)).toEqual(['Console maître', 'Bastion site A']); // seules les instances sur un satellite
    fireEvent.change(from, { target: { value: 'i2' } });
    fireEvent.click(screen.getByText("Vérifier la clé d'hôte"));
    await screen.findByTestId('ssh-fp');
    expect(apiFetch).toHaveBeenCalledWith('/api/modules/ssh-bastion/hostkey', { method: 'POST', json: { host: '192.168.1.50', port: 22, instanceId: 'i2' } });
    fireEvent.click(screen.getByText('Faire confiance et se connecter'));
    await waitFor(() => expect(sendModuleMessage).toHaveBeenCalledWith('ssh-bastion', 'ssh-bastion.open', expect.objectContaining({ adhoc: expect.objectContaining({ host: '192.168.1.50', fromInstanceId: 'i2' }) })));
  });
});
