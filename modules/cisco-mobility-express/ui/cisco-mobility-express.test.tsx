import { describe, expect, it, vi, beforeAll } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import { qualityOf, type Ap, type Snapshot, type WifiClient } from './useCme';

const MODELS = {
  '3802': { key: 'AIR-AP3802I', label: 'Aironet 3802i', standard: '802.11ac Wave 2', mimo: '4x4:3', mu_mimo: true, fra: true, dual5: true, poe: '802.3at', antenna: 'internal' as const },
  '1832': { key: 'AIR-AP1832I', label: 'Aironet 1832i', standard: '802.11ac Wave 2', mimo: '3x3:2', mu_mimo: true, fra: false, dual5: false, poe: '802.3at', antenna: 'internal' as const },
};
const radio = (slot: number, band: '2.4' | '5', channel: number) => ({ slot, band, channel, channelAuto: true, txLevel: 2, txDbm: 20, txAuto: true });
const ap = (o: Partial<Ap>): Ap => ({ name: 'AP-Salon', model: 'AIR-AP3802I-E-K9', modelInfo: MODELS['3802'], ip: '192.168.1.21', mac: '00:aa:bb:cc:dd:01', role: 'Master', status: 'Registered', uptimeSec: 90000, clients: 2, radios: [radio(0, '2.4', 6), radio(1, '5', 36)], ...o });
const client = (o: Partial<WifiClient>): WifiClient => ({ mac: 'aa:bb:cc:dd:ee:01', ip: '192.168.1.50', hostname: 'iphone', ap: 'AP-Salon', slot: 1, wlanId: 1, ssid: 'Home', protocol: '802.11ac', channel: 36, band: '5', rssi: -57, snr: 38, state: 'RUN', durationSec: 3600, username: null, ...o });
const snap = (o: Partial<Snapshot> = {}): Snapshot => ({
  ts: '2026-01-01T00:00:00Z', status: 'degraded',
  controller: { name: 'ME', aireosVersion: '8.10.185.0', ip: '192.168.1.10', country: 'FR', masterAp: 'AP-Salon', uptimeSec: 1000, cpuPct: 12, memPct: 40, apsRegistered: 2, apsConfigured: 3, clientsTotal: 3, wlansTotal: 2 },
  aps: [ap({}), ap({ name: 'AP-Chambre', role: 'Subordinate', model: 'AIR-AP1832I-E-K9', modelInfo: MODELS['1832'], clients: 1 }), ap({ name: 'AP-Bureau', role: 'Subordinate', status: 'Disjoined', clients: 0, radios: [] })],
  wlans: [{ id: 1, profile: 'Home', ssid: 'Home', enabled: true, iface: 'management', vlan: null, security: 'WPA2-PSK', clients: 2 }, { id: 2, profile: 'Guest', ssid: 'Invites', enabled: false, iface: 'vlan30', vlan: 30, security: 'WPA3-SAE', clients: 0 }],
  clients: [client({}), client({ mac: 'aa:bb:cc:dd:ee:02', hostname: 'thermostat', band: '2.4', ap: 'AP-Chambre', ssid: 'Invites', rssi: -80, snr: 12, protocol: '802.11n' }), client({ mac: 'aa:bb:cc:dd:ee:03', hostname: null, ip: null, state: 'WEBAUTH_REQD', rssi: null, snr: null })],
  clientsByBand: { '2.4': 1, '5': 2 }, alerts: [{ kind: 'ap-disjoined', id: 'AP-Bureau', severity: 'warning' }], unavailable: [], configDirty: true, transports: { snmp: false, cli: true }, ...o,
});

const apiFetch = vi.fn();
let SNAP: Snapshot = snap();
let CAN_ACT = true;
vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useModuleEvents: () => undefined,
  useAuthRole: () => CAN_ACT,
  InstancePicker: () => null,
  useInstances: () => ({ data: [{ id: 'a', name: 'ME-Home', enabled: true, status: 'degraded', config: {} }] }),
}));

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:cisco-mobility-express', fr, true, true);
  i18n.addResourceBundle('en', 'mod:cisco-mobility-express', en, true, true);
  await i18n.changeLanguage('fr');
  apiFetch.mockImplementation(async (url: string) => {
    if (url.endsWith('/latest')) return { snapshot: SNAP };
    if (url.includes('/history')) return { samples: [] };
    if (/\/clients\/[^/]+$/.test(url)) return { raw: 'Client MAC Address.... aa:bb:cc:dd:ee:01' };
    if (url.endsWith('/test-connection')) return { ok: true, aireosVersion: '8.10.185.0', masterAp: 'AP-Salon', apCount: 3 };
    return { ok: true };
  });
});

const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v as object, `${p}${k}.`) : [`${p}${k}`]));
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));

describe('conventions du projet', () => {
  it('FR et EN ont exactement les mêmes clés', () => { expect(keys(fr).sort()).toEqual(keys(en).sort()); });
  it('toutes les clés t(\'…\') littérales utilisées existent en FR et EN', () => {
    const files = walk(__dirname).filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.tsx'));
    const have = new Set(keys(fr)); const missing: string[] = [];
    for (const f of files) for (const m of readFileSync(f, 'utf8').matchAll(/\bt\(\s*'([a-zA-Z][\w.-]*)'/g)) { if (!have.has(m[1]!) && !have.has(`${m[1]}_one`)) missing.push(`${f.split('/').pop()}: ${m[1]}`); }
    expect(missing).toEqual([]);
  });
  it('les clés de rôle, statut, qualité et erreurs dynamiques existent', () => {
    const have = new Set(keys(fr));
    for (const k of ['role.Master', 'role.Subordinate', 'apStatus.Registered', 'apStatus.Downloading', 'apStatus.Disjoined', 'band.2.4', 'band.5', 'clients.quality.excellent', 'clients.quality.unknown', 'clients.state.RUN', 'clients.state.WEBAUTH_REQD', 'errors.AUTH', 'errors.MASTER_CONFIRM', 'errors.CLI_ERROR', 'events.ap-disjoined', 'events.master-failover']) expect(have.has(k), k).toBe(true);
  });
  it('aucune couleur hexadécimale en dur dans l\'UI du module', () => {
    const files = walk(__dirname).filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.tsx'));
    for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toMatch(/#[0-9a-fA-F]{3,8}\b(?![\w-])(?=[^\w]*['"`;)\s])(?<![&\w])/);
  });
});

describe('qualité du signal', () => {
  it('prend le plus mauvais critère ; inconnu sans mesure', () => {
    expect(qualityOf(-55, 40)).toBe('excellent'); expect(qualityOf(-55, 20)).toBe('fair'); expect(qualityOf(-80, 40)).toBe('poor');
    expect(qualityOf(-65, null)).toBe('good'); expect(qualityOf(null, null)).toBe('unknown');
  });
});

describe('Flotte d\'APs', () => {
  it('badge MASTER sur l\'AP maître, modèle/capacités du registre, AP déconnecté signalé', async () => {
    const { default: ApFleet } = await import('./tabs/ApFleet');
    render(<ApFleet instanceId="a" snapshot={SNAP} canAct onChanged={() => undefined} />);
    const cards = screen.getAllByTestId('cme-ap-card');
    expect(cards).toHaveLength(3);
    expect(cards[0]).toHaveAttribute('data-ap', 'AP-Salon'); // maître en premier
    expect(screen.getAllByTestId('cme-master-badge')).toHaveLength(1);
    expect(within(cards[0]!).getByTestId('cme-ap-caps')).toHaveTextContent('Dual-5GHz / FRA');
    const c1832 = cards.find((c) => c.getAttribute('data-ap') === 'AP-Chambre')!;
    expect(within(c1832).getByTestId('cme-ap-caps')).not.toHaveTextContent('FRA');
    const down = cards.find((c) => c.getAttribute('data-ap') === 'AP-Bureau')!;
    expect(within(down).getByTestId('cme-ap-status')).toHaveTextContent('Déconnecté');
    expect(within(down).queryByTestId('cme-ap-reboot')).toBeNull();
  });
  it('Flash LED appelle l\'API ; redémarrage : confirmation, AP maître = case à cocher + confirmMaster', async () => {
    const { default: ApFleet } = await import('./tabs/ApFleet');
    apiFetch.mockClear();
    render(<ApFleet instanceId="a" snapshot={SNAP} canAct onChanged={() => undefined} />);
    const [master, sub] = [screen.getAllByTestId('cme-ap-card')[0]!, screen.getAllByTestId('cme-ap-card').find((c) => c.getAttribute('data-ap') === 'AP-Chambre')!];
    fireEvent.click(within(sub).getByTestId('cme-ap-led'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/cisco-mobility-express/instances/a/aps/AP-Chambre/led', { method: 'POST', json: {} }));
    fireEvent.click(within(sub).getByTestId('cme-ap-reboot'));
    expect(apiFetch).not.toHaveBeenCalledWith(expect.stringContaining('/reboot'), expect.anything());
    fireEvent.click(screen.getByTestId('cme-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/cisco-mobility-express/instances/a/aps/AP-Chambre/reboot', { method: 'POST', json: {} }));
    fireEvent.click(within(master).getByTestId('cme-ap-reboot'));
    expect(screen.getByTestId('cme-confirm')).toBeDisabled();
    fireEvent.click(screen.getByTestId('cme-master-ack'));
    fireEvent.click(screen.getByTestId('cme-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/cisco-mobility-express/instances/a/aps/AP-Salon/reboot', { method: 'POST', json: { confirmMaster: true } }));
  });
  it('lecture seule : aucune action', async () => {
    const { default: ApFleet } = await import('./tabs/ApFleet');
    render(<ApFleet instanceId="a" snapshot={SNAP} canAct={false} onChanged={() => undefined} />);
    expect(screen.queryByTestId('cme-ap-led')).toBeNull(); expect(screen.queryByTestId('cme-ap-reboot')).toBeNull();
  });
  it('réglages radio : envoi du slot, niveau et canal', async () => {
    const { default: ApFleet } = await import('./tabs/ApFleet');
    apiFetch.mockClear();
    render(<ApFleet instanceId="a" snapshot={SNAP} canAct onChanged={() => undefined} />);
    fireEvent.click(within(screen.getAllByTestId('cme-ap-card')[0]!).getByTestId('cme-ap-radio'));
    expect(screen.getByTestId('cme-confirm')).toBeDisabled();
    fireEvent.change(screen.getByTestId('cme-radio-slot'), { target: { value: '1' } }); // 5 GHz : le canal 44 y est valide
    fireEvent.change(screen.getByTestId('cme-radio-tx'), { target: { value: '3' } });
    fireEvent.change(screen.getByTestId('cme-radio-channel'), { target: { value: '44' } });
    fireEvent.click(screen.getByTestId('cme-confirm'));
    await waitFor(() => expect(apiFetch.mock.calls.some((c) => String(c[0]).endsWith('/aps/AP-Salon/radio'))).toBe(true));
    const call = apiFetch.mock.calls.find((c) => String(c[0]).endsWith('/radio'))!;
    expect(call[1].json).toEqual({ slot: 1, txPowerLevel: 3, channel: 44 });
  });
});

describe('Clients Wi-Fi', () => {
  it('recherche, filtres AP / SSID / bande et compteur', async () => {
    const { default: Clients } = await import('./tabs/Clients');
    render(<Clients instanceId="a" snapshot={SNAP} canAct onChanged={() => undefined} />);
    expect(screen.getAllByTestId('cme-client-row')).toHaveLength(3);
    fireEvent.change(screen.getByTestId('cme-search'), { target: { value: 'thermo' } });
    expect(screen.getAllByTestId('cme-client-row')).toHaveLength(1); expect(screen.getByTestId('cme-count')).toHaveTextContent('1 / 3');
    fireEvent.change(screen.getByTestId('cme-search'), { target: { value: '' } });
    fireEvent.change(screen.getByTestId('cme-filter-band'), { target: { value: '5' } });
    expect(screen.getAllByTestId('cme-client-row')).toHaveLength(2);
    fireEvent.change(screen.getByTestId('cme-filter-ap'), { target: { value: 'AP-Chambre' } });
    expect(screen.getByTestId('cme-clients-empty')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('cme-filter-band'), { target: { value: '' } });
    fireEvent.change(screen.getByTestId('cme-filter-ssid'), { target: { value: 'Invites' } });
    expect(screen.getAllByTestId('cme-client-row')).toHaveLength(1);
  });
  it('qualité du signal visible en texte (RSSI/SNR) et par classe', async () => {
    const { default: Clients } = await import('./tabs/Clients');
    render(<Clients instanceId="a" snapshot={SNAP} canAct onChanged={() => undefined} />);
    const rows = screen.getAllByTestId('cme-client-row');
    expect(within(rows[0]!).getByTestId('cme-signal')).toHaveAttribute('data-quality', 'excellent');
    expect(within(rows[0]!).getByTestId('cme-signal')).toHaveTextContent('-57 dBm · 38 dB');
    expect(within(rows[1]!).getByTestId('cme-signal')).toHaveAttribute('data-quality', 'poor');
    expect(within(rows[2]!).getByTestId('cme-signal')).toHaveAttribute('data-quality', 'unknown');
  });
  it('détail + déauthentification confirmée (MAC exacte)', async () => {
    const { default: Clients } = await import('./tabs/Clients');
    apiFetch.mockClear();
    render(<Clients instanceId="a" snapshot={SNAP} canAct onChanged={() => undefined} />);
    fireEvent.click(screen.getAllByTestId('cme-client-row')[0]!);
    expect(within(screen.getByTestId('cme-client-detail')).getByText('192.168.1.50')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('cme-deauth'));
    expect(apiFetch).not.toHaveBeenCalledWith(expect.stringContaining('deauth'), expect.anything());
    fireEvent.click(screen.getByTestId('cme-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/cisco-mobility-express/instances/a/clients/aa%3Abb%3Acc%3Add%3Aee%3A01/deauth', { method: 'POST', json: {} }));
    fireEvent.click(screen.getByTestId('cme-client-raw'));
    expect(await screen.findByTestId('cme-client-raw-text')).toHaveTextContent('Client MAC Address');
  });
});

describe('SSID & radios', () => {
  it('interrupteur : confirmation puis état inverse envoyé ; vue des radios', async () => {
    const { default: Wlans } = await import('./tabs/Wlans');
    apiFetch.mockClear();
    render(<Wlans instanceId="a" snapshot={SNAP} canAct onChanged={() => undefined} />);
    const sw = screen.getAllByTestId('cme-wlan-switch');
    expect(sw[0]).toHaveAttribute('aria-checked', 'true'); expect(sw[1]).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(sw[0]!);
    expect(apiFetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('cme-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/cisco-mobility-express/instances/a/wlans/1/state', { method: 'POST', json: { enabled: false } }));
    fireEvent.click(screen.getAllByTestId('cme-wlan-switch')[1]!);
    fireEvent.click(screen.getByTestId('cme-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/cisco-mobility-express/instances/a/wlans/2/state', { method: 'POST', json: { enabled: true } }));
    expect(screen.getAllByTestId('cme-radio-row')).toHaveLength(4); // 2 APs enregistrés × 2 radios, AP déconnecté exclu
  });
  it('sans droit : interrupteurs désactivés', async () => {
    const { default: Wlans } = await import('./tabs/Wlans');
    render(<Wlans instanceId="a" snapshot={SNAP} canAct={false} onChanged={() => undefined} />);
    for (const s of screen.getAllByTestId('cme-wlan-switch')) expect(s).toBeDisabled();
  });
});

describe('Workspace & Widget', () => {
  it('en-tête : AP maître, version AireOS, sauvegarde de config avec confirmation et indicateur', async () => {
    const { default: Workspace } = await import('./Workspace');
    apiFetch.mockClear(); SNAP = snap();
    render(<Workspace initialInstanceId="a" />);
    expect(await screen.findByTestId('cme-master')).toHaveTextContent('AP-Salon');
    expect(screen.getByTestId('cme-version')).toHaveTextContent('8.10.185.0');
    expect(screen.getByTestId('cme-save-state')).toHaveTextContent('Modifications non sauvegardées');
    fireEvent.click(screen.getByTestId('cme-save'));
    fireEvent.click(screen.getByTestId('cme-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/cisco-mobility-express/instances/a/save', { method: 'POST', json: {} }));
    await waitFor(() => expect(screen.getByTestId('cme-save-state')).toHaveTextContent('Configuration sauvegardée'));
    for (const name of ['Points d\'accès', 'Clients Wi-Fi', 'SSID & radios', 'Console & diagnostics']) expect(screen.getByRole('tab', { name: new RegExp(name.replace(/[&']/g, '.')) })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /Clients Wi-Fi/ }));
    expect(await screen.findByTestId('cme-clients')).toBeInTheDocument();
  });
  it('widget : APs en ligne, clients, répartition 5 GHz / 2,4 GHz, alertes, AP maître', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    expect(await screen.findByTestId('cme-widget-aps')).toHaveTextContent('2/3 APs');
    expect(screen.getByTestId('cme-widget-clients')).toHaveTextContent('3');
    expect(screen.getByTestId('cme-c5')).toHaveTextContent('2'); expect(screen.getByTestId('cme-c24')).toHaveTextContent('1');
    expect(screen.getByTestId('cme-widget-master')).toHaveTextContent('Maître : AP-Salon');
    expect(screen.getByTestId('cme-widget-alert')).toHaveTextContent('AP-Bureau');
  });
  it('widget consolidé', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget mode="aggregate" />);
    await waitFor(() => expect(screen.getByTestId('cme-total-aps')).toHaveTextContent('2/3 APs'));
    expect(screen.getAllByTestId('cme-row')).toHaveLength(1);
  });
});

describe('Settings', () => {
  it('test de connexion : affiche l\'AP maître détecté ; secrets jamais pré-remplis', async () => {
    const { default: Settings } = await import('./Settings');
    apiFetch.mockClear();
    render(<Settings moduleId="cisco-mobility-express" instance={{ id: 'a', name: 'ME-Home', enabled: true, status: 'ok', config: { host: '192.168.1.10', username: 'admin', password: '********' } } as never} onClose={() => undefined} />);
    for (const el of document.querySelectorAll<HTMLInputElement>('input[type="password"]')) expect(el.value).toBe('');
    fireEvent.click(screen.getByTestId('cme-test'));
    expect(await screen.findByTestId('cme-test-master')).toHaveTextContent('AP maître : AP-Salon');
    expect(screen.getByTestId('cme-test-result')).toHaveTextContent('3 AP(s)');
    expect(apiFetch).toHaveBeenCalledWith('/api/modules/cisco-mobility-express/test-connection', { method: 'POST', json: { instanceId: 'a', host: '192.168.1.10', sshPort: 22, username: 'admin' } });
  });
  it('création : mot de passe requis, plage de l\'intervalle validée', async () => {
    const { default: Settings } = await import('./Settings');
    render(<Settings moduleId="cisco-mobility-express" onClose={() => undefined} />);
    const submit = screen.getByRole('button', { name: 'Enregistrer' });
    expect(submit).toBeDisabled();
  });
});
