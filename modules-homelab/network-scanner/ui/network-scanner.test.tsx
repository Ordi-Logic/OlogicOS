import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
// @ts-expect-error module backend JS sans déclaration de types (données pures)
import { PORTS, CATEGORIES, RISKS } from '../backend/signatures.js';
import { safeUrl, applyFilter, type Host, type Port } from './useScanner';

const port = (p: number, over: Partial<Port> = {}): Port => ({ port: p, protocol: 'tcp', serviceName: 'SSH', category: 'remote-access', detectedApp: null, banner: null, webUrl: null, riskLevel: 'low', firstSeenAt: '2026-01-01T00:00:00Z', ...over });
const host = (ip: string, over: Partial<Host> = {}): Host => ({
  instanceId: 'a', ip, hostname: null, macAddress: null, vendor: null, status: 'online', firstSeenAt: '2025-01-01T00:00:00Z', lastSeenAt: '2026-01-01T00:00:00Z',
  latencyMs: 3, isTrusted: true, customLabel: '', notes: '', openPorts: [], ...over,
}) as Host;
let hosts: Host[] = [];
const apiFetch = vi.fn();
type Ev = { type: string; instanceId: string | null; payload: Record<string, unknown> };
const handlers = new Set<(e: Ev) => void>(); // plusieurs hooks écoutent le bus (progression, inventaire, services)
let handler: ((e: Ev) => void) | null = null;

vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useModuleEvents: (_m: string, _i: string | undefined, fn: (e: Ev) => void) => { handlers.add(fn); handler = (e) => handlers.forEach((f) => f(e)); },
  useAuthRole: () => true,
  InstancePicker: () => null,
  useInstances: () => ({ data: [{ id: 'a', name: 'VLAN-10-Serveurs', enabled: true, status: 'ok', config: {} }, { id: 'b', name: 'VLAN-20-IoT', enabled: true, status: 'ok', config: {}, satelliteId: 's1' }] }),
}));

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:network-scanner', fr, true, true);
  i18n.addResourceBundle('en', 'mod:network-scanner', en, true, true);
  await i18n.changeLanguage('fr');
});

beforeEach(() => {
  hosts = [
    host('10.0.10.5', { hostname: 'pve1', macAddress: 'bc:24:11:aa:bb:cc', vendor: 'Proxmox (VM)', isTrusted: true, customLabel: 'Serveur Dell R730xd',
      openPorts: [port(22, { detectedApp: 'OpenSSH', banner: 'SSH-2.0-OpenSSH_9.6' }), port(8006, { serviceName: 'Proxmox VE', category: 'virtualization', detectedApp: 'Proxmox VE', webUrl: 'https://10.0.10.5:8006/' })] }),
    host('10.0.10.9', { isTrusted: false, firstSeenAt: new Date().toISOString(), openPorts: [port(23, { serviceName: 'Telnet', riskLevel: 'high' })] }),
    host('10.0.10.20', { status: 'offline', isTrusted: true }),
  ];
  handler = null; handlers.clear();
  apiFetch.mockReset();
  apiFetch.mockImplementation(async (url: string, opts?: { method?: string; json?: unknown }) => {
    if (url.endsWith('/hosts') ) return { hosts: url.includes('/instances/a/') ? hosts : [] };
    if (/\/hosts\/10\.0\.10\.\d+$/.test(url) && opts?.method === 'PATCH') return { host: { ...hosts[0], ...(opts.json as object) } };
    if (/\/hosts\/10\.0\.10\.\d+$/.test(url)) return { host: hosts[0], changes: [{ at: '2026-01-02T00:00:00Z', type: 'port-opened', ip: '10.0.10.5', port: 8006, detail: null }] };
    if (url.includes('/changes')) return { changes: [{ at: '2026-01-02T10:00:00Z', type: 'host-discovered', ip: '10.0.10.9', port: null, detail: null }, { at: '2026-01-03T10:00:00Z', type: 'port-opened', ip: '10.0.10.5', port: 8006, detail: null }] };
    if (url.endsWith('/services')) return { services: url.includes('/instances/a/') ? [
      { ip: '10.0.10.30', hostname: null, port: 3306, scheme: 'tcp', app: 'MySQL / MariaDB', version: '8.0.36', category: 'database', targetModuleId: 'mysql-manager', confidence: 'high', suggestedName: 'MySQL (10.0.10.30)', prefill: { name: 'MySQL (10.0.10.30)', config: { host: '10.0.10.30', port: 3306 } }, status: 'unmanaged', managedBy: null },
      { ip: '10.0.10.5', hostname: 'pve1', port: 8006, scheme: 'https', app: 'Proxmox VE', version: null, category: 'virtualization', targetModuleId: 'proxmox-ve', confidence: 'high', suggestedName: 'Proxmox VE (10.0.10.5)', prefill: { name: 'x', config: {} }, status: 'managed', managedBy: { instanceId: 'z', name: 'PVE-R730' } }] : [], modules: { 'mysql-manager': 'module.name', 'proxmox-ve': 'module.name' } };
    if (url.endsWith('/oui')) return { source: 'bundled', updatedAt: null, entries: 54193 };
    if (url.endsWith('/oui/update')) return { source: 'updated', updatedAt: '2026-12-19T10:00:00Z', entries: 54200 };
    if (url.endsWith('/scan') && !opts?.method) return { running: null, scans: [] };
    if (url.endsWith('/scan')) return { ok: true, scanId: 'x', targets: 254 };
    if (url.endsWith('/adhoc')) return { ip: '10.0.10.5', alive: true, latencyMs: 2, hostname: 'pve1', openPorts: [port(22)] };
    if (url.endsWith('/test-connection')) return { ok: true, targets: 242, excluded: 12, ports: 50, errors: [], engine: 'native-tcp' };
    return { ok: true };
  });
});

describe('locales & conventions', () => {
  const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v as object, `${p}${k}.`) : [`${p}${k}`]));
  it('FR et EN ont exactement les mêmes clés', () => { expect(keys(fr).sort()).toEqual(keys(en).sort()); });
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : /\.tsx?$/.test(f) && !f.includes('.test.') ? [join(d, f)] : []));
  it('aucune couleur hexadécimale en dur', () => {
    for (const file of walk(__dirname)) expect(readFileSync(file, 'utf8'), file).not.toMatch(/#[0-9a-fA-F]{3,8}\b(?!\w)/);
  });
  it('toutes les clés statiques t(...) existent', () => {
    const has = (o: unknown, path: string) => path.split('.').reduce<unknown>((a, k) => (a && typeof a === 'object' ? (a as Record<string, unknown>)[k] : undefined), o) !== undefined;
    const missing: string[] = [];
    for (const file of walk(__dirname)) for (const m of readFileSync(file, 'utf8').matchAll(/\bt\(\s*'([A-Za-z0-9_.-]+)'/g)) if (!has(fr, m[1])) missing.push(`${file}: ${m[1]}`);
    expect(missing).toEqual([]);
  });
  it('clés dynamiques : un texte pour chaque port, catégorie, risque, type de changement et code d\'erreur', () => {
    for (const p of Object.keys(PORTS)) expect(fr.ports, `port ${p}`).toHaveProperty(p);
    for (const c of CATEGORIES) expect(fr.category).toHaveProperty(c);
    for (const r of RISKS) expect(fr.risk).toHaveProperty(r);
    for (const k of ['host-discovered', 'host-offline', 'host-recovered', 'port-opened', 'port-closed', 'service-changed']) expect(fr.changes).toHaveProperty(k);
    for (const k of ['bad_format', 'range_too_wide', 'bad_order', 'forbidden_range', 'public_range', 'empty', 'bad_port', 'too_many_ports', 'nmap_unavailable', 'scan_in_progress', 'out_of_scope', 'rate_limited', 'invalid_input']) expect(fr.errors).toHaveProperty(k);
    for (const k of ['scan-progress', 'scan-complete', 'host-discovered', 'host-offline', 'host-recovered', 'port-opened', 'port-closed', 'risky-port', 'action']) expect(fr.events).toHaveProperty(k);
  });
  it('safeUrl refuse tout schéma autre que http(s)', () => {
    expect(safeUrl('https://10.0.0.1:8006/')).toBe('https://10.0.0.1:8006/');
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'ftp://x', '//x', 'https://a b', null, '']) expect(safeUrl(bad as string)).toBeNull();
  });
  it('applyFilter : en ligne, non approuvés, à risque, recherche', () => {
    expect(applyFilter(hosts, 'online', '').length).toBe(2);
    expect(applyFilter(hosts, 'untrusted', '').map((h) => h.ip)).toEqual(['10.0.10.9']);
    expect(applyFilter(hosts, 'risky', '').map((h) => h.ip)).toEqual(['10.0.10.9']);
    expect(applyFilter(hosts, 'all', 'proxmox').map((h) => h.ip)).toEqual(['10.0.10.5']);
    expect(applyFilter(hosts, 'all', '8006').map((h) => h.ip)).toEqual(['10.0.10.5']);
  });
});

describe('Widget', () => {
  it('affiche hôtes en ligne, ports ouverts et badges d\'alerte', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    expect(await screen.findByTestId('netscan-online')).toHaveTextContent(/^2/);
    await waitFor(() => expect(screen.getByTestId('netscan-ports')).toHaveTextContent('3 ports ouverts'));
    expect(screen.getByTestId('netscan-untrusted')).toHaveTextContent('1 non approuvé');
    expect(screen.getByTestId('netscan-risky')).toHaveTextContent('1 à risque');
  });
  it('« Lancer un scan » déclenche POST /scan', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Lancer un scan' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/network-scanner/instances/a/scan', { method: 'POST', json: {} }));
    expect(await screen.findByRole('progressbar')).toBeInTheDocument();
  });
  it('consolidé : agrège les plages', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget mode="aggregate" />);
    expect(await screen.findByText('2 plage(s) surveillée(s)')).toBeInTheDocument();
  });
});

describe('Workspace', () => {
  it('inventaire : lignes, ports, lien externe sûr, statut approuvé/non approuvé', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Inventaire des hôtes' }));
    const rows = await screen.findAllByTestId('host-row');
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByText('Serveur Dell R730xd')).toBeInTheDocument();
    const link = within(rows[0]).getByRole('link', { name: /https:\/\/10\.0\.10\.5:8006\//i });
    expect(link).toHaveAttribute('target', '_blank'); expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(within(rows[0]).getByText('Approuvé')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Nouveau')).toBeInTheDocument();
    expect(within(rows[2]).getByText('Hors ligne')).toBeInTheDocument();
  });
  it('filtres rapides', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Inventaire des hôtes' }));
    await screen.findAllByTestId('host-row');
    fireEvent.click(screen.getByRole('button', { name: 'Nouveaux / non approuvés' }));
    expect(screen.getAllByTestId('host-row')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Ports à risque' }));
    expect(screen.getAllByTestId('host-row')[0]).toHaveTextContent('10.0.10.9');
    fireEvent.click(screen.getByRole('button', { name: 'En ligne' }));
    expect(screen.getAllByTestId('host-row')).toHaveLength(2);
  });
  it('tiroir : bannières, description du port, enregistrement du nom/notes/approbation', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Inventaire des hôtes' }));
    fireEvent.click((await screen.findAllByTestId('host-row'))[0]);
    const drawer = await screen.findByTestId('host-drawer');
    expect(within(drawer).getByText('SSH-2.0-OpenSSH_9.6')).toBeInTheDocument();
    expect(within(drawer).getByText(/Proxmox VE : interface web/)).toBeInTheDocument();
    fireEvent.change(within(drawer).getByLabelText('Nom personnalisé'), { target: { value: 'PVE principal' } });
    fireEvent.change(within(drawer).getByLabelText('Notes'), { target: { value: 'rack 2' } });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/network-scanner/instances/a/hosts/10.0.10.5', { method: 'PATCH', json: { isTrusted: true, customLabel: 'PVE principal', notes: 'rack 2' } }));
    expect(await within(drawer).findByText('Enregistré')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('host-drawer')).toBeNull());
  });
  it('« Scanner maintenant » lance un scan par plage et suit la progression Socket.io', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Inventaire des hôtes' }));
    await screen.findAllByTestId('host-row');
    fireEvent.click(screen.getByRole('button', { name: 'Scanner maintenant' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/network-scanner/instances/b/scan', { method: 'POST', json: { profile: 'ologicos' } }));
    expect(apiFetch).toHaveBeenCalledWith('/api/modules/network-scanner/instances/a/scan', { method: 'POST', json: { profile: 'ologicos' } });
    act(() => { handler?.({ type: 'network-scanner.scan-progress', instanceId: 'a', payload: { percent: 40, hostsFound: 3 } }); handler?.({ type: 'network-scanner.scan-progress', instanceId: 'b', payload: { percent: 60, hostsFound: 1 } }); });
    expect(await screen.findByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
    act(() => { handler?.({ type: 'network-scanner.scan-complete', instanceId: 'a', payload: {} }); handler?.({ type: 'network-scanner.scan-complete', instanceId: 'b', payload: {} }); });
    await waitFor(() => expect(screen.queryByTestId('scan-progress')).toBeNull());
  });
  it('matrice : regroupe par port, hôtes en ligne seulement', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Inventaire des hôtes' }));
    await screen.findAllByTestId('host-row');
    fireEvent.click(screen.getByRole('tab', { name: 'Ports & services' }));
    const rows = await screen.findAllByTestId('matrix-row');
    expect(rows.map((r) => r.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('8006'), expect.stringContaining('Telnet')]));
    expect(screen.queryByText('10.0.10.20')).toBeNull();
  });
  it('journal des changements et filtre par type', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Journal des changements' }));
    expect((await screen.findAllByTestId('change-row'))[0]).toHaveTextContent('Port ouvert');
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'host-discovered' } });
    expect(screen.getAllByTestId('change-row')).toHaveLength(2); // une ligne par plage (même mock)
    expect(screen.getAllByTestId('change-row')[0]).toHaveTextContent('Nouvel hôte');
  });
  it('scan ad hoc : envoie cible + ports, affiche le résultat, traduit les erreurs', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Scan ad hoc' }));
    fireEvent.change(screen.getByLabelText('IP ou nom d\'hôte'), { target: { value: '10.0.10.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Scanner' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/network-scanner/adhoc', { method: 'POST', json: { host: '10.0.10.5', ports: '22,80,443,8006' } }));
    expect(await screen.findByTestId('adhoc-result')).toHaveTextContent('Résultat pour 10.0.10.5');
  });
  it('scan ad hoc depuis un satellite : choix de l\'instance dont le site exécute le scan', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Scan ad hoc' }));
    fireEvent.change(screen.getByLabelText('IP ou nom d\'hôte'), { target: { value: '10.0.10.5' } });
    fireEvent.change(screen.getByLabelText('Exécuter depuis'), { target: { value: 'b' } }); // seules les instances sur un satellite sont proposées
    expect(within(screen.getByLabelText('Exécuter depuis')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Console maître', 'VLAN-20-IoT']);
    fireEvent.click(screen.getByRole('button', { name: 'Scanner' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/network-scanner/adhoc', { method: 'POST', json: { host: '10.0.10.5', ports: '22,80,443,8006', instanceId: 'b' } }));
  });
  it('services : regroupés par module, statut Nouveau/Supervisé, Ignorer et Configurer', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('button', { name: /Tous/ }));
    const rows = await screen.findAllByTestId('service-row');
    expect(rows).toHaveLength(2);
    expect(screen.getByTestId('services-group-proxmox-ve')).toBeInTheDocument();
    expect(within(rows[0]).getByTestId('service-status-unmanaged')).toBeInTheDocument();
    expect(within(rows[1]).getByTestId('service-status-managed')).toHaveTextContent('Déjà configuré');
    expect(within(rows[1]).getByText('Instance : PVE-R730')).toBeInTheDocument();
    expect(within(rows[1]).queryByRole('button')).toBeNull();
    fireEvent.click(within(rows[0]).getByRole('button', { name: 'Ignorer' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/network-scanner/instances/a/services/ignore', { method: 'POST', json: { ip: '10.0.10.30', port: 3306, targetModuleId: 'mysql-manager' } }));
    fireEvent.click(within(rows[0]).getByRole('button', { name: '+ Configurer l\'instance' }));
  });
});

describe('Settings', () => {
  it('test de plage : affiche le nombre d\'IP ; erreurs traduites ; validation du formulaire', async () => {
    const { default: Settings } = await import('./Settings');
    const onClose = vi.fn();
    render(<Settings moduleId="network-scanner" onClose={onClose} />);
    expect(screen.getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/^Nom du segment/), { target: { value: 'LAN' } });
    fireEvent.change(screen.getByLabelText(/^Plages IP/), { target: { value: '192.168.1.0/24' } });
    expect(screen.getByRole('button', { name: 'Enregistrer' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Tester la plage' }));
    expect(await screen.findByText(/242 IP ciblées \(12 exclues\), 50 ports/)).toBeInTheDocument();
    apiFetch.mockImplementationOnce(async () => ({ ok: false, targets: 0, excluded: 0, ports: 50, errors: [{ token: '10.0.0.0/8', code: 'range_too_wide' }] }));
    fireEvent.click(screen.getByRole('button', { name: 'Tester la plage' }));
    expect(await screen.findByText(/Plage trop large/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^Parallélisme/), { target: { value: '999' } });
    expect(screen.getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/^Parallélisme/), { target: { value: '50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/instances', expect.objectContaining({ method: 'POST', json: expect.objectContaining({ moduleId: 'network-scanner', name: 'LAN', config: expect.objectContaining({ ipRanges: '192.168.1.0/24', concurrency: 50, scanEngine: 'native-tcp', portProfile: 'quick-homelab' }) }) })));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
  it('profil personnalisé : champ de ports obligatoire', async () => {
    const { default: Settings } = await import('./Settings');
    render(<Settings moduleId="network-scanner" onClose={() => undefined} />);
    fireEvent.change(screen.getByLabelText(/^Nom du segment/), { target: { value: 'LAN' } });
    fireEvent.change(screen.getByLabelText(/^Plages IP/), { target: { value: '192.168.1.0/24' } });
    fireEvent.change(screen.getByLabelText(/^Profil de ports/), { target: { value: 'custom' } });
    expect(screen.getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/^Ports personnalisés/), { target: { value: '22,80' } });
    expect(screen.getByRole('button', { name: 'Enregistrer' })).toBeEnabled();
  });
});

describe('Base des fabricants', () => {
  it('affiche la source puis se met à jour depuis l\'interface ; erreur traduite', async () => {
    const { default: OuiStatus } = await import('./components/OuiStatus');
    render(<OuiStatus canAct />);
    expect(await screen.findByTestId('oui-info')).toHaveTextContent('embarqué');
    fireEvent.click(screen.getByRole('button', { name: fr.oui.update }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/network-scanner/oui/update', { method: 'POST' }));
    expect(await screen.findByText(fr.oui.done)).toBeInTheDocument();
    expect(screen.getByTestId('oui-info')).toHaveTextContent('Mis à jour');
  });
  it('viewer : pas de bouton ; échec : message traduit', async () => {
    const { default: OuiStatus } = await import('./components/OuiStatus');
    const { unmount } = render(<OuiStatus canAct={false} />);
    await screen.findByTestId('oui-info');
    expect(screen.queryByRole('button', { name: fr.oui.update })).toBeNull();
    unmount();
    const { ApiError } = await import('@ologicos/sdk');
    const base = apiFetch.getMockImplementation()!;
    apiFetch.mockImplementation(async (url: string, opts?: { method?: string }) => { if (url.endsWith('/oui/update')) throw new ApiError(502, 'UNREACHABLE'); return base(url, opts); });
    render(<OuiStatus canAct />);
    fireEvent.click(await screen.findByRole('button', { name: fr.oui.update }));
    expect((await screen.findByRole('alert')).textContent).toBe(fr.oui.errors.UNREACHABLE);
  });
});
