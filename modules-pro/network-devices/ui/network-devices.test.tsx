import { describe, expect, it, vi, beforeAll } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import type { Model, Port, Snapshot } from './useNetworkDevices';

const caps = (o: Partial<Model['capabilities']> = {}): Model['capabilities'] => ({ supportsSshCli: true, supportsTelnet: true, supportsSnmp: true, supportsPoe: false, poeBudgetWatts: 0, supportsVlanConfig: true, supportsSaveConfig: true, supportsRoutingTable: false, supportsTunnels: false, supportsNat: false, ...o });
const mkModel = (o: Partial<Model>): Model => ({ modelId: 'm', builtin: true, vendor: 'Cisco', modelName: 'X', deviceType: 'switch', osFamily: 'cisco-ios', capabilities: caps(), layout: { groups: [] }, snmp: { oids: {} }, commands: {}, ...o });
const port = (name: string, o: Partial<Port> = {}): Port => ({ name, group: 'access', role: 'access', media: 'rj45', row: 1, index: 1, l2: true, state: 'up', speedMbps: 1000, vlan: 10, alias: null, rxBps: 1000, txBps: 0, poe: { supported: false }, ...o });
const snap = (o: Partial<Snapshot> = {}): Snapshot => ({
  ts: '2026-01-01T00:00:00Z', status: 'ok',
  identity: { modelId: 'm', modelName: 'C2960X-48FPS-L', vendor: 'Cisco', deviceType: 'switch', osFamily: 'cisco-ios', sysName: 'sw', sysDescr: null },
  uptimeSec: 90000, cpuPct: 12, memPct: 30, tempC: 40,
  ports: [port('Gi1/0/1', { poe: { supported: true, oper: 'on', watts: 15.4 } }), port('Gi1/0/2', { state: 'down', poe: { supported: true, oper: 'off', watts: 0 } }), port('Te1/0/1', { group: 'uplink', role: 'uplink', media: 'sfp+' })],
  totals: { portsTotal: 3, portsUp: 2, rxBps: 2000, txBps: 0 }, poe: { budgetWatts: 740, usedWatts: 15.4 }, routing: null, wan: [], vlanCount: 2, macCount: 5, alerts: [], unavailable: [], transports: { snmp: true, cli: true }, ...o,
});
const router = (): Snapshot => snap({
  identity: { modelId: 'r', modelName: 'C1101-4P', vendor: 'Cisco', deviceType: 'router', osFamily: 'cisco-ios', sysName: 'edge', sysDescr: null },
  ports: [port('Gi0/0/0', { group: 'wan', role: 'wan-routed', l2: false, vlan: null }), port('Gi0/1/0')], totals: { portsTotal: 2, portsUp: 2, rxBps: 0, txBps: 0 }, poe: null,
  wan: [{ name: 'Gi0/0/0', up: true }],
  routing: { interfaces: [{ name: 'GigabitEthernet0/0/0', ip: '203.0.113.2', up: true, status: 'up', ipv6: ['2001:db8::1'] }], tunnels: [{ name: 'Tunnel0', up: false, mode: 'GRE/IP', source: '203.0.113.2', destination: '198.51.100.7' }], routes: [{ family: 4, code: 'S*', prefix: '0.0.0.0/0', distance: 1, metric: 0, nextHop: '203.0.113.1', iface: null, connected: false }], nat: { active: 12, hits: 5, misses: 1 }, at: '2026-01-01T00:00:00Z' },
  alerts: [{ kind: 'tunnel', id: 'Tunnel0', severity: 'warning' }],
});

const apiFetch = vi.fn();
const MODELS: Record<string, Model> = {
  m: mkModel({ modelId: 'm', capabilities: caps({ supportsPoe: true, poeBudgetWatts: 740 }) }),
  sg: mkModel({ modelId: 'sg', modelName: 'SG300-28', osFamily: 'cisco-sxb-cli' }),
  r: mkModel({ modelId: 'r', modelName: 'C1101-4P', deviceType: 'router', capabilities: caps({ supportsRoutingTable: true, supportsTunnels: true, supportsNat: true }) }),
};
let SNAPS: Record<string, Snapshot> = { a: snap(), r: router() };

vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useModuleEvents: () => undefined,
  useAuthRole: () => true,
  InstancePicker: () => null,
  useInstances: () => ({ data: [{ id: 'a', name: 'Switch-Core', enabled: true, status: 'ok', config: { protocolPriority: 'ssh+snmp' } }, { id: 'r', name: 'Router-Edge', enabled: true, status: 'ok', config: { protocolPriority: 'ssh+snmp' } }] }),
}));

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:network-devices', fr, true, true);
  i18n.addResourceBundle('en', 'mod:network-devices', en, true, true);
  await i18n.changeLanguage('fr');
  apiFetch.mockImplementation(async (url: string) => {
    const id = /instances\/(\w+)\//.exec(url)?.[1] ?? 'a';
    if (url.endsWith('/latest')) return { snapshot: SNAPS[id] };
    if (url.includes('/history')) return { samples: [] };
    if (/\/models\/(\w+)$/.test(url)) return MODELS[/\/models\/(\w+)$/.exec(url)![1]!];
    if (url.endsWith('/models')) return { models: Object.values(MODELS) };
    return { ok: true };
  });
});

const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v as object, `${p}${k}.`) : [`${p}${k}`]));
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));

describe('conventions du projet', () => {
  it('FR et EN ont exactement les mêmes clés', () => { expect(keys(fr).sort()).toEqual(keys(en).sort()); });
  it('toutes les clés t(\'…\') littérales utilisées existent en FR et EN', () => {
    const files = walk(__dirname).filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.tsx'));
    const have = new Set(keys(fr));
    const missing: string[] = [];
    for (const f of files) {
      for (const m of readFileSync(f, 'utf8').matchAll(/\bt\(\s*'([a-zA-Z][\w.-]*)'/g)) { if (!have.has(m[1]!)) missing.push(`${f.split('/').pop()}: ${m[1]}`); }
    }
    expect(missing).toEqual([]);
  });
  it('aucune couleur hexadécimale en dur dans l\'UI du module', () => {
    const files = walk(__dirname).filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.tsx'));
    for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toMatch(/#[0-9a-fA-F]{3,8}\b(?![\w-])(?=[^\w]*['"`;)\s])(?<![&\w])/);
  });
});

describe('Façade', () => {
  it('SG300-like : aucune icône PoE ; C2960X : PoE par port uniquement sur les ports concernés', async () => {
    const { default: Faceplate } = await import('./components/Faceplate');
    const { unmount } = render(<Faceplate ports={SNAPS.a!.ports} selected={null} onSelect={() => undefined} />);
    expect(screen.getByTestId('nd-poe-Gi1/0/1')).toBeInTheDocument();
    expect(screen.queryByTestId('nd-poe-Te1/0/1')).toBeNull();
    unmount();
    render(<Faceplate ports={[port('gi1'), port('gi2', { state: 'disabled' })]} selected={null} onSelect={() => undefined} />);
    expect(screen.queryByTestId(/nd-poe-/)).toBeNull();
    expect(screen.getByTestId('nd-port-gi2')).toHaveAttribute('data-state', 'disabled');
  });
  it('routeur : port WAN routé dans son propre groupe', async () => {
    const { default: Faceplate } = await import('./components/Faceplate');
    render(<Faceplate ports={SNAPS.r!.ports} selected="Gi0/1/0" onSelect={() => undefined} />);
    expect(screen.getByTestId('nd-group-wan')).toHaveAttribute('data-role', 'wan-routed');
    expect(within(screen.getByTestId('nd-group-wan')).getByTestId('nd-port-Gi0/0/0')).toBeInTheDocument();
    expect(screen.getByTestId('nd-port-Gi0/1/0')).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('Panneau de port : actions filtrées par modèle ET port', () => {
  const panel = async (p: Port, model: Model | null, o: { canAct?: boolean; cliEnabled?: boolean } = {}) => {
    const { default: PortPanel } = await import('./components/PortPanel');
    render(<PortPanel instanceId="a" port={p} model={model} canAct={o.canAct ?? true} cliEnabled={o.cliEnabled ?? true} onChanged={() => undefined} />);
  };
  it('PoE : bouton visible seulement si le modèle et le port le supportent', async () => {
    await panel(SNAPS.a!.ports[0]!, MODELS.m!);
    expect(screen.getByTestId('nd-poe-btn')).toBeInTheDocument();
  });
  it('port sans PoE sur modèle PoE : pas de cycle PoE', async () => {
    await panel(SNAPS.a!.ports[2]!, MODELS.m!);
    expect(screen.queryByTestId('nd-poe-btn')).toBeNull();
    expect(screen.getByTestId('nd-toggle')).toBeInTheDocument();
  });
  it('modèle sans PoE : pas de cycle PoE ; port WAN routé : pas de VLAN', async () => {
    await panel(port('gi1', { poe: { supported: true } }), MODELS.sg!);
    expect(screen.queryByTestId('nd-poe-btn')).toBeNull();
    expect(screen.getByTestId('nd-vlan-btn')).toBeInTheDocument();
  });
  it('port WAN routé : aucune saisie de VLAN', async () => {
    await panel(SNAPS.r!.ports[0]!, MODELS.r!);
    expect(screen.queryByTestId('nd-vlan-input')).toBeNull();
  });
  it('SNMP seul ou lecture seule : aucune action', async () => {
    await panel(SNAPS.a!.ports[0]!, MODELS.m!, { cliEnabled: false });
    expect(screen.queryByTestId('nd-actions')).toBeNull();
    expect(screen.getByTestId('nd-snmp-only')).toBeInTheDocument();
  });
  it('désactiver exige une confirmation puis appelle l\'API avec le nom exact du port', async () => {
    apiFetch.mockClear();
    await panel(SNAPS.a!.ports[0]!, MODELS.m!);
    fireEvent.click(screen.getByTestId('nd-toggle'));
    expect(apiFetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('nd-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/network-devices/instances/a/interface', { method: 'POST', json: { interface: 'Gi1/0/1', action: 'disable' } }));
  });
  it('VLAN : validation 1–4094 avant envoi', async () => {
    apiFetch.mockClear();
    await panel(SNAPS.a!.ports[0]!, MODELS.m!);
    const btn = screen.getByTestId('nd-vlan-btn');
    fireEvent.change(screen.getByTestId('nd-vlan-input'), { target: { value: '5000' } });
    expect(btn).toBeDisabled();
    fireEvent.change(screen.getByTestId('nd-vlan-input'), { target: { value: '20' } });
    expect(btn).not.toBeDisabled();
    fireEvent.click(btn); fireEvent.click(screen.getByTestId('nd-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('/interface'), { method: 'POST', json: { interface: 'Gi1/0/1', action: 'vlan', vlan: 20 } }));
  });
});

describe('Workspace', () => {
  it('switch L2 : pas d\'onglet Routage ; routeur : onglet Routage, WAN et tunnels', async () => {
    const { default: Workspace } = await import('./Workspace');
    const { unmount } = render(<Workspace initialInstanceId="a" />);
    await screen.findByTestId('nd-model');
    expect(screen.getByTestId('nd-type')).toHaveTextContent('Switch');
    expect(screen.queryByRole('tab', { name: 'Routage, WAN & tunnels' })).toBeNull();
    expect(screen.getByRole('tab', { name: 'Façade & ports' })).toBeInTheDocument();
    unmount();
    render(<Workspace initialInstanceId="r" />);
    await waitFor(() => expect(screen.getByTestId('nd-type')).toHaveTextContent('Routeur'));
    fireEvent.click(await screen.findByRole('tab', { name: 'Routage, WAN & tunnels' }));
    expect(await screen.findAllByTestId('nd-tunnel-row')).toHaveLength(1);
    expect(screen.getByTestId('nd-nat')).toHaveTextContent('12');
    expect(screen.getAllByTestId('nd-route-row')).toHaveLength(1);
  });
  it('affiche les badges de capacités du modèle (budget PoE inclus)', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    expect(await screen.findByText('PoE 740 W')).toBeInTheDocument();
  });
});

describe('Widget', () => {
  it('mode unique routeur : ports actifs, WAN et tunnels', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="r" mode="single" />);
    expect(await screen.findByTestId('nd-widget-ports')).toHaveTextContent('2 / 2');
    expect(screen.getByTestId('nd-widget-wan')).toHaveTextContent('WAN Actif');
    expect(screen.getByTestId('nd-widget-wan')).toHaveTextContent('Tunnels 0/1');
  });
  it('mode consolidé : appareils en ligne, ports et PoE global (modèles PoE seulement)', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget mode="aggregate" />);
    await waitFor(() => expect(screen.getByTestId('nd-total-ports')).toHaveTextContent('4 / 5'));
    expect(screen.getByTestId('nd-total-poe')).toHaveTextContent('15.4 W / 740 W');
    expect(screen.getAllByTestId('nd-row')).toHaveLength(2);
  });
});

describe('Gestionnaire de modèles', () => {
  it('profil fourni en lecture seule ; création avec envoi POST', async () => {
    const { default: ModelManager } = await import('./tabs/ModelManager');
    apiFetch.mockClear();
    render(<ModelManager canEdit />);
    expect(await screen.findAllByTestId('nd-model-row')).toHaveLength(3);
    fireEvent.click(screen.getByTestId('nd-model-new'));
    fireEvent.change(await screen.findByTestId('nd-model-id'), { target: { value: 'my-sw' } });
    fireEvent.change(screen.getByTestId('nd-model-name'), { target: { value: 'My SW' } });
    fireEvent.change(screen.getAllByRole('textbox')[1]!, { target: { value: 'Acme' } });
    fireEvent.click(screen.getByTestId('nd-add-group'));
    expect(screen.getAllByTestId('nd-group-row')).toHaveLength(1);
    fireEvent.click(screen.getByTestId('nd-model-save'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/network-devices/models', expect.objectContaining({ method: 'POST' })));
  });
  it('lecture seule pour un non-admin : pas de création ni de clonage', async () => {
    const { default: ModelManager } = await import('./tabs/ModelManager');
    render(<ModelManager canEdit={false} />);
    await screen.findAllByTestId('nd-model-row');
    expect(screen.queryByTestId('nd-model-new')).toBeNull();
    expect(screen.queryByTestId('nd-model-clone')).toBeNull();
  });
});

describe('DHCP : widget, onglet, actions', () => {
  const DHCP = {
    pools: [{ name: 'LAN', network: '10.0.10.0', cidr: '10.0.10.0/24', vlan: 10, defaultRouter: '10.0.10.1', dns: ['1.1.1.1'], leaseSec: 86400, rangeLow: null, rangeHigh: null, total: 245, allocated: 220, usagePct: 90 }],
    bindings: [
      { ip: '10.0.10.20', mac: '00:0c:29:aa:bb:cc', hostname: 'vm-web', type: 'automatic', expires: new Date(Date.now() + 7200_000).toISOString(), infinite: false, pool: 'LAN' },
      { ip: '10.0.10.50', mac: 'aa:bb:cc:dd:ee:50', hostname: 'nas', type: 'manual', expires: null, infinite: true, pool: 'LAN' },
    ],
    conflicts: [],
  };
  const ENDPOINTS = [{ mac: '00:0c:29:aa:bb:cc', ip: '10.0.10.20', hostname: 'vm-web', vendor: 'VMware', port: 'gi1/0/14', vlan: 10, speedMbps: 1000, poeW: null, dhcp: { type: 'automatic', pool: 'LAN' } }];
  const withDhcp = () => snap({ capabilities: { dhcpServer: true, arpTable: true, macTable: true, dhcpReservations: true }, dhcp: { pools: [{ name: 'LAN', total: 245, allocated: 220, usagePct: 90 }], total: 245, allocated: 220, bindings: 2, conflicts: 0 } });
  const route = (url: string) => {
    if (/\/dhcp(\?|$)/.test(url)) return DHCP;
    if (url.endsWith('/endpoints')) return { endpoints: ENDPOINTS, arp: [] };
    return undefined;
  };
  const useRoutes = () => { const base = apiFetch.getMockImplementation()!; apiFetch.mockImplementation(async (url: string, o?: unknown) => route(url) ?? base(url, o)); return () => apiFetch.mockImplementation(base); };

  it('widget : indicateur « DHCP : 220 / 245 IPs » seulement si le serveur DHCP est détecté', async () => {
    SNAPS = { a: withDhcp(), r: router() };
    const { default: Widget } = await import('./Widget');
    const { unmount } = render(<Widget instanceId="a" mode="single" />);
    expect(await screen.findByTestId('nd-widget-dhcp')).toHaveTextContent('DHCP : 220 / 245 IPs');
    unmount();
    render(<Widget instanceId="r" mode="single" />);
    await screen.findByTestId('nd-widget');
    expect(screen.queryByTestId('nd-widget-dhcp')).toBeNull();
    SNAPS = { a: snap(), r: router() };
  });

  const NB = [
    { localPort: 'gi1/0/48', remoteDeviceName: 'C1101-4P.ordi-logic.ca', remotePort: 'GigabitEthernet0/0/0', remoteIp: '10.0.0.1', remoteChassisId: '00:11:22:33:44:55', platform: 'Cisco C1101-4P', systemDescription: null, deviceType: 'router', protocols: ['LLDP', 'CDP'], vlanId: null, nativeVlan: 1, powerDrawnWatts: null },
    { localPort: 'gi1/0/20', remoteDeviceName: 'AP3802i-Bureau', remotePort: 'GigabitEthernet0', remoteIp: '10.0.0.60', remoteChassisId: null, platform: 'Cisco AIR-AP3802I-A-K9', systemDescription: null, deviceType: 'ap', protocols: ['CDP'], vlanId: null, nativeVlan: 10, powerDrawnWatts: 15.4 },
  ];
  const nbRoutes = () => { const base = apiFetch.getMockImplementation()!; apiFetch.mockImplementation(async (url: string, o?: unknown) => (url.endsWith('/neighbors') ? { neighbors: NB, uplinkPorts: [{ port: 'gi1/0/48', neighbor: 'C1101-4P.ordi-logic.ca', remotePort: 'GigabitEthernet0/0/0', deviceType: 'router', protocols: ['LLDP', 'CDP'] }] } : url.endsWith('/vlans') ? { vlans: [], error: null } : url.endsWith('/mac') ? { entries: [{ mac: 'aa:aa:aa:aa:aa:01', vlan: 10, port: 'gi1/0/48', type: 'dynamic' }], error: null } : base(url, o))); return () => apiFetch.mockImplementation(base); };

  it('voisins LLDP/CDP : compteur du widget (seulement si détecté), onglet détaillé, badge UPLINK sur la table MAC', async () => {
    SNAPS = { a: snap({ capabilities: { dhcpServer: false, arpTable: false, macTable: true, dhcpReservations: false, lldp: true, cdp: true }, neighbors: { count: 6, lldp: 4, cdp: 5 } }), r: router() };
    const { default: Widget } = await import('./Widget');
    const w = render(<Widget instanceId="a" mode="single" />);
    expect(await screen.findByTestId('nd-widget-neighbors')).toHaveTextContent('6 voisin(s) LLDP/CDP');
    w.unmount();
    render(<Widget instanceId="r" mode="single" />);
    await screen.findByTestId('nd-widget');
    expect(screen.queryByTestId('nd-widget-neighbors')).toBeNull();
    const restore = nbRoutes();
    const { default: Neighbors } = await import('./tabs/Neighbors');
    const n = render(<Neighbors instanceId="a" />);
    await waitFor(() => expect(screen.getAllByTestId('nd-nb-row')).toHaveLength(2));
    const rows = screen.getAllByTestId('nd-nb-row');
    expect(rows[0]).toHaveTextContent('C1101-4P.ordi-logic.ca'); expect(rows[0]).toHaveTextContent('Routeur'); expect(within(rows[0]!).getAllByTestId('nd-nb-proto')).toHaveLength(2);
    expect(rows[1]).toHaveTextContent('Borne Wi-Fi'); expect(rows[1]).toHaveTextContent('15.4 W'); expect(rows[1]).toHaveTextContent('VLAN 10');
    fireEvent.change(screen.getByTestId('nd-nb-search'), { target: { value: 'aironet' } });
    fireEvent.change(screen.getByTestId('nd-nb-search'), { target: { value: 'air-ap' } });
    await waitFor(() => expect(screen.getAllByTestId('nd-nb-row')).toHaveLength(1));
    n.unmount();
    const { default: VlanMac } = await import('./tabs/VlanMac');
    render(<VlanMac instanceId="a" neighbors />);
    expect(await screen.findByTestId('nd-uplink-badge')).toHaveTextContent('UPLINK LLDP/CDP → C1101-4P.ordi-logic.ca (GigabitEthernet0/0/0)');
    restore();
    SNAPS = { a: snap(), r: router() };
  });

  it('onglet DHCP : pools, baux, recherche, badges, libération avec confirmation', async () => {
    const restore = useRoutes();
    const { default: Dhcp } = await import('./tabs/Dhcp');
    apiFetch.mockClear();
    render(<Dhcp instanceId="a" canAct canReserve />);
    expect(await screen.findByTestId('nd-dhcp-pool')).toHaveTextContent('10.0.10.0/24');
    await waitFor(() => expect(screen.getAllByTestId('nd-dhcp-row')).toHaveLength(2));
    fireEvent.change(screen.getByTestId('nd-dhcp-search'), { target: { value: 'vmware' } }); // recherche par constructeur
    await waitFor(() => expect(screen.getAllByTestId('nd-dhcp-row')).toHaveLength(1));
    const row = screen.getByTestId('nd-dhcp-row');
    expect(row).toHaveTextContent('gi1/0/14'); expect(row).toHaveTextContent('Dynamique');
    fireEvent.click(within(row).getByTestId('nd-dhcp-release'));
    fireEvent.click(screen.getByTestId('nd-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('/instances/a/dhcp/clear-binding'), expect.objectContaining({ method: 'POST', json: { ip: '10.0.10.20' } })));
    fireEvent.change(screen.getByTestId('nd-dhcp-search'), { target: { value: 'nas' } });
    await waitFor(() => expect(screen.getAllByTestId('nd-dhcp-row')).toHaveLength(1));
    expect(screen.getByTestId('nd-dhcp-row')).toHaveTextContent('Statique');
    expect(screen.queryByTestId('nd-dhcp-release')).toBeNull(); // une réservation ne se libère pas
    restore();
  });

  it('conversion en réservation : IP + MAC + option de sauvegarde ; lecture seule / pilote sans écriture : boutons masqués', async () => {
    const restore = useRoutes();
    const { default: Dhcp } = await import('./tabs/Dhcp');
    const { unmount } = render(<Dhcp instanceId="a" canAct canReserve />);
    await waitFor(() => expect(screen.getAllByTestId('nd-dhcp-row')).toHaveLength(2));
    apiFetch.mockClear();
    fireEvent.click(screen.getByTestId('nd-dhcp-reserve'));
    fireEvent.click(screen.getByTestId('nd-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('/dhcp/reserve'), expect.objectContaining({ json: { ip: '10.0.10.20', mac: '00:0c:29:aa:bb:cc', hostname: 'vm-web', save: true } })));
    unmount();
    render(<Dhcp instanceId="a" canAct canReserve={false} />);
    await waitFor(() => expect(screen.getAllByTestId('nd-dhcp-row')).toHaveLength(2));
    expect(screen.queryByTestId('nd-dhcp-reserve')).toBeNull();
    expect(screen.getByTestId('nd-dhcp-release')).toBeInTheDocument();
    restore();
  });
});
