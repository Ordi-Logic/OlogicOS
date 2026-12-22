import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import { updateTone, fmtBytes, type Snapshot, type Updates, type Pkg } from './useHost';

const NS = 'mod:linux-host-monitor';
const pkg = (o: Partial<Pkg>): Pkg => ({ name: 'vim', current: '1', candidate: '2', arch: 'amd64', repo: 'jammy-updates', security: false, kernel: false, ...o });
const PKGS: Pkg[] = [pkg({ name: 'libssl3', security: true }), pkg({ name: 'openssh-server', security: true }), pkg({ name: 'linux-image-generic', kernel: true }), pkg({ name: 'vim' })];
const UPD = (o: Partial<Updates> = {}): Updates => ({ manager: 'apt', checkedAt: '2026-01-01T00:00:00Z', securityKnown: true, total: 4, security: 2, kernel: 1, packages: PKGS, ...o });
const snap = (o: Partial<Snapshot> = {}): Snapshot => ({
  ts: '2026-01-01T00:00:00Z', status: 'ok', hostname: 'web01', os: { id: 'ubuntu', prettyName: 'Ubuntu 22.04 LTS', version: '22.04' }, kernel: '5.15.0-91', arch: 'x86_64', uptimeSec: 90000, rebootRequired: true,
  cpu: { model: 'Xeon', cores: 4, usagePct: 12.4, user: 8, system: 4, iowait: 0.4, idle: 87.6, load: [0.5, 0.4, 0.3] },
  mem: { total: 8e9, used: 4e9, available: 4e9, buffers: 1e8, cached: 2e9, usedPct: 50, swap: { total: 2e9, used: 5e8, usedPct: 25 } },
  disks: [{ mount: '/', device: '/dev/sda2', type: 'ext4', size: 5e10, used: 4.6e10, avail: 3e9, pct: 94 }], io: [{ dev: 'sda', readBps: 1000, writeBps: 2000 }], temps: [{ label: 'cpu', c: 45 }],
  net: [{ name: 'eth0', rxBytes: 1e6, txBytes: 5e5, rxBps: 100, txBps: 50, addrs: ['192.168.1.20/24'] }], failedServices: [{ unit: 'nginx.service', description: null }], systemState: 'degraded', ...o,
});

const apiFetch = vi.fn();
let SNAP: Snapshot = snap();
let UPDATES: Updates | null = UPD();
let CAN_ACT = true;
let MODULES: { id: string; status: string }[] = [];
const openWorkspace = vi.fn();
let handler: ((e: { type: string; payload: Record<string, unknown> }) => void) | null = null;
vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useModuleEvents: (_m: string, _i: string, h: typeof handler) => { handler = h; },
  useAuthRole: () => CAN_ACT,
  InstancePicker: () => null,
  useModules: () => ({ data: MODULES }),
  useOpenWorkspace: () => openWorkspace,
  useInstances: () => ({ data: [{ id: 'a', name: 'web01', enabled: true, status: 'ok', config: {} }] }),
}));

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', NS, fr, true, true);
  i18n.addResourceBundle('en', NS, en, true, true);
  await i18n.changeLanguage('fr');
});
beforeEach(() => {
  SNAP = snap(); UPDATES = UPD(); CAN_ACT = true; handler = null; MODULES = [{ id: 'ssh-bastion', status: 'loaded' }]; openWorkspace.mockReset(); apiFetch.mockReset();
  apiFetch.mockImplementation(async (url: string, opts?: { method?: string }) => {
    if (url.endsWith('/latest')) return { snapshot: SNAP, updates: UPDATES ? { ...UPDATES, packages: undefined } : null };
    if (url.includes('/history')) return { samples: [{ ts: 't1', cpu: 10, mem: 50, swap: 25, disk: 94, load1: 0.5 }, { ts: 't2', cpu: 20, mem: 51, swap: 25, disk: 94, load1: 0.6 }] };
    if (url.endsWith('/updates')) return { updates: UPDATES, applyRun: null };
    if (url.endsWith('/services')) return { services: [{ unit: 'nginx.service', load: 'loaded', active: 'failed', sub: 'failed', description: 'Web' }, { unit: 'ssh.service', load: 'loaded', active: 'active', sub: 'running', description: 'SSH' }] };
    if (url.includes('/processes?')) return { processes: [{ pid: 77, user: 'www', cpu: 55, mem: 3, elapsed: '05:00', command: 'php-fpm' }] };
    if (url.includes('/logs')) return { text: 'nginx started' };
    if (url.endsWith('/test-connection')) return { ok: true, distro: 'Ubuntu 22.04', arch: 'x86_64', kernel: '5.15', packageManager: 'apt', sudo: 'nopasswd', hostKeySha256: 'SHA256:abc' };
    if (opts?.method === 'POST' && url.endsWith('/updates/apply')) return { runId: 'r1' };
    return { ok: true };
  });
});

const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v as object, `${p}${k}.`) : [`${p}${k}`]));
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const sources = () => walk(__dirname).filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.tsx'));

describe('conventions du projet', () => {
  it('FR et EN ont exactement les mêmes clés', () => { expect(keys(fr).sort()).toEqual(keys(en).sort()); });
  it('toutes les clés t(\'…\') littérales utilisées existent', () => {
    const have = new Set(keys(fr)); const missing: string[] = [];
    for (const f of sources()) for (const m of readFileSync(f, 'utf8').matchAll(/\bt\(\s*'([a-zA-Z][\w.-]*)'/g)) { if (!have.has(m[1]!) && !have.has(`${m[1]}_one`)) missing.push(`${f.split('/').pop()}: ${m[1]}`); }
    expect(missing).toEqual([]);
  });
  it('clés dynamiques (erreurs du backend, événements, confirmations, sudo) présentes', () => {
    const have = new Set(keys(fr));
    const manifest = JSON.parse(readFileSync(join(__dirname, '..', 'module.json'), 'utf8')) as { events: string[]; instanceConfig: { schema: { key: string; label: string }[] } };
    for (const e of manifest.events) expect(have.has(`events.${e.split('.')[1]}`), e).toBe(true);
    for (const f of manifest.instanceConfig.schema) expect(have.has(f.label), f.label).toBe(true);
    for (const k of ['SUDO_REQUIRED', 'SUDO_DENIED', 'HOST_KEY', 'AUTH', 'update_in_progress', 'NO_AUDIT', 'PARTIAL_UPGRADE', 'PROTECTED_PROCESS', 'FORBIDDEN', 'invalid_unit']) expect(have.has(`errors.${k}`), k).toBe(true);
    for (const k of ['security', 'selection', 'all']) { expect(have.has(`updates.confirm.${k}.title`)).toBe(true); expect(have.has(`updates.confirm.${k}.warn`)).toBe(true); }
    for (const k of ['root', 'nopasswd', 'password', 'required', 'none']) expect(have.has(`settings.sudo.${k}`), k).toBe(true);
  });
  it('aucune couleur hexadécimale en dur dans l\'UI du module', () => {
    for (const f of sources()) expect(readFileSync(f, 'utf8'), f).not.toMatch(/#[0-9a-fA-F]{3,8}\b(?![\w-])(?=[^\w]*['"`;)\s])(?<![&\w])/);
  });
  it('seul import du cœur autorisé : @ologicos/sdk', () => {
    for (const f of sources()) expect(readFileSync(f, 'utf8'), f).not.toMatch(/from\s+['"](\.\.\/)+core|@core\//);
  });
});

describe('utilitaires', () => {
  it('badge : sécurité = danger, standard = warn, à jour = ok, inconnu = muted', () => {
    expect(updateTone(UPD())).toBe('danger'); expect(updateTone(UPD({ security: 0 }))).toBe('warn');
    expect(updateTone(UPD({ total: 0, security: 0 }))).toBe('ok'); expect(updateTone(null)).toBe('muted'); expect(updateTone(UPD({ manager: null }))).toBe('muted');
  });
  it('fmtBytes', () => { expect(fmtBytes(null)).toBe('—'); expect(fmtBytes(512)).toBe('512 B'); expect(fmtBytes(1536)).toBe('1.5 KiB'); });
});

describe('Widget', () => {
  it('hostname, distribution, uptime, 3 jauges et badge MAJ sécurité + reboot', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    await waitFor(() => expect(screen.getByTestId('lhm-widget-host')).toHaveTextContent('web01'));
    expect(screen.getByTestId('lhm-widget-os')).toHaveTextContent('Ubuntu 22.04 LTS');
    expect(screen.getAllByRole('meter')).toHaveLength(3);
    await waitFor(() => expect(screen.getByTestId('lhm-updates-badge')).toHaveTextContent('4 MAJ (2 sécu)'));
    expect(screen.getByTestId('lhm-updates-badge')).toHaveAttribute('data-tone', 'danger');
    expect(screen.getByTestId('lhm-reboot-badge')).toBeInTheDocument();
  });
  it('à jour : badge « 0 à jour » ; mode compact sans jauge disque', async () => {
    UPDATES = UPD({ total: 0, security: 0, kernel: 0, packages: [] }); SNAP = snap({ rebootRequired: false });
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" compact />);
    await waitFor(() => expect(screen.getByTestId('lhm-updates-badge')).toHaveTextContent('0 à jour'));
    expect(screen.getByTestId('lhm-updates-badge')).toHaveAttribute('data-tone', 'ok');
    expect(screen.queryByTestId('lhm-reboot-badge')).toBeNull(); expect(screen.getAllByRole('meter')).toHaveLength(2);
  });
});

describe('Workspace', () => {
  it('en-tête OS/noyau/uptime, bandeau reboot, 4 onglets, vérification manuelle', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    await waitFor(() => expect(screen.getByTestId('lhm-os')).toHaveTextContent('Ubuntu 22.04 LTS'));
    expect(screen.getByTestId('lhm-kernel')).toHaveTextContent('5.15.0-91'); expect(screen.getByTestId('lhm-uptime')).toHaveTextContent('1 j 1 h');
    expect(screen.getByTestId('lhm-reboot-banner')).toBeInTheDocument();
    expect(screen.getAllByRole('tab')).toHaveLength(4);
    expect(screen.getByTestId('lhm-disks')).toHaveTextContent('ext4');
    fireEvent.click(screen.getByTestId('lhm-check'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/linux-host-monitor/instances/a/updates/check', { method: 'POST', json: {} }));
  });
  it('redémarrage : double confirmation (saisie du nom d\'hôte) puis appel avec confirmReboot', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    await waitFor(() => screen.getByTestId('lhm-reboot'));
    fireEvent.click(screen.getByTestId('lhm-reboot'));
    expect(screen.getByTestId('lhm-confirm')).toBeDisabled();
    fireEvent.change(screen.getByTestId('lhm-reboot-input'), { target: { value: 'autre' } });
    expect(screen.getByTestId('lhm-confirm')).toBeDisabled();
    fireEvent.change(screen.getByTestId('lhm-reboot-input'), { target: { value: 'web01' } });
    fireEvent.click(screen.getByTestId('lhm-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/linux-host-monitor/instances/a/reboot', { method: 'POST', json: { confirm: 'web01', confirmReboot: true } }));
  });
  it('lien rapide : ouvre le Bastion SSH sur la cible de cet hôte', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByTestId('lhm-ssh'));
    expect(openWorkspace).toHaveBeenCalledWith('ssh-bastion', { prompt: 'target:linux-host-monitor:a' });
  });
  it.each([
    ['sans le module ssh-bastion', () => { MODULES = []; }],
    ['module ssh-bastion en erreur', () => { MODULES = [{ id: 'ssh-bastion', status: 'error' }]; }],
    ['rôle viewer', () => { CAN_ACT = false; }],
  ])('lien rapide masqué : %s', async (_n, arrange) => {
    arrange();
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    await waitFor(() => screen.getByTestId('lhm-check'));
    expect(screen.queryByTestId('lhm-ssh')).not.toBeInTheDocument();
  });
  it('lecture seule : actions désactivées', async () => {
    CAN_ACT = false;
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    await waitFor(() => screen.getByTestId('lhm-check'));
    expect(screen.getByTestId('lhm-check')).toBeDisabled(); expect(screen.getByTestId('lhm-reboot')).toBeDisabled();
  });
});

describe('Onglet Mises à jour', () => {
  const open = async () => {
    const { default: UpdatesTab } = await import('./tabs/Updates');
    render(<UpdatesTab instanceId="a" summary={UPD({ packages: undefined })} canAct onChanged={() => undefined} />);
    await waitFor(() => expect(screen.getAllByRole('checkbox')).toHaveLength(4));
  };
  it('compteurs, badges sécurité/noyau, installation sécurité avec confirmation', async () => {
    await open();
    expect(screen.getByTestId('lhm-cnt-total')).toHaveTextContent('4'); expect(screen.getByTestId('lhm-cnt-security')).toHaveTextContent('2'); expect(screen.getByTestId('lhm-cnt-kernel')).toHaveTextContent('1');
    expect(screen.getAllByTestId('lhm-sec-badge')).toHaveLength(2);
    fireEvent.click(screen.getByTestId('lhm-apply-security'));
    expect(apiFetch).not.toHaveBeenCalledWith(expect.stringContaining('/apply'), expect.anything());
    fireEvent.click(screen.getByTestId('lhm-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/linux-host-monitor/instances/a/updates/apply', { method: 'POST', json: { scope: 'security', confirm: true } }));
    await waitFor(() => expect(screen.getByTestId('lhm-running')).toBeInTheDocument());
  });
  it('sélection : paquets cochés envoyés ; terminal en direct, ANSI nettoyé, fin de run', async () => {
    await open();
    expect(screen.getByTestId('lhm-apply-selection')).toBeDisabled();
    fireEvent.click(screen.getByLabelText('vim'));
    fireEvent.click(screen.getByTestId('lhm-apply-selection'));
    fireEvent.click(screen.getByTestId('lhm-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/linux-host-monitor/instances/a/updates/apply', { method: 'POST', json: { scope: 'selection', confirm: true, packages: ['vim'] } }));
    await waitFor(() => screen.getByTestId('lhm-running'));
    act(() => { handler?.({ type: 'linux-host-monitor.update-output', payload: { runId: 'AUTRE', chunk: 'ignoré\n' } }); });
    act(() => { handler?.({ type: 'linux-host-monitor.update-output', payload: { runId: 'r1', chunk: '\u001b[1mReading\u001b[0m package' } }); });
    act(() => { handler?.({ type: 'linux-host-monitor.update-output', payload: { runId: 'r1', chunk: ' lists...\nSetting up vim\n' } }); });
    expect(screen.getByTestId('lhm-terminal')).toHaveTextContent('Reading package lists...');
    expect(screen.getByTestId('lhm-terminal')).toHaveTextContent('Setting up vim');
    expect(screen.getByTestId('lhm-terminal').textContent).not.toContain('ignoré'); expect(screen.getByTestId('lhm-terminal').textContent).not.toContain('\u001b');
    act(() => { handler?.({ type: 'linux-host-monitor.update-output', payload: { runId: 'r1', done: true, code: 0, error: null } }); });
    await waitFor(() => expect(screen.getByTestId('lhm-result')).toHaveTextContent('succès'));
    expect(screen.queryByTestId('lhm-running')).toBeNull();
  });
  it('gestionnaire sans notion de sécurité : bouton sécurité désactivé et explication', async () => {
    UPDATES = UPD({ manager: 'pacman', securityKnown: false, security: null, packages: [pkg({ name: 'linux', kernel: true })], total: 1, kernel: 1 });
    const { default: UpdatesTab } = await import('./tabs/Updates');
    render(<UpdatesTab instanceId="a" summary={UPDATES} canAct onChanged={() => undefined} />);
    await waitFor(() => screen.getByTestId('lhm-nosec'));
    expect(screen.getByTestId('lhm-apply-security')).toBeDisabled(); expect(screen.getByTestId('lhm-apply-selection')).toBeDisabled();
  });
  it('liste vide : message « à jour » ; liste périmée signalée', async () => {
    UPDATES = UPD({ total: 0, security: 0, kernel: 0, packages: [], stale: true, error: 'CONNECT' });
    const { default: UpdatesTab } = await import('./tabs/Updates');
    render(<UpdatesTab instanceId="a" summary={UPDATES} canAct onChanged={() => undefined} />);
    await waitFor(() => screen.getByTestId('lhm-uptodate'));
    expect(screen.getByTestId('lhm-stale')).toHaveTextContent('Hôte injoignable');
  });
});

describe('Services et processus', () => {
  it('filtre En échec, confirmation puis action, journal', async () => {
    const { default: Services } = await import('./tabs/Services');
    render(<Services instanceId="a" canAct />);
    await waitFor(() => expect(screen.getAllByTestId('lhm-svc-row')).toHaveLength(2));
    fireEvent.click(screen.getByTestId('lhm-filter-failed'));
    expect(screen.getAllByTestId('lhm-svc-row')).toHaveLength(1);
    expect(within(screen.getByTestId('lhm-svc-row')).getAllByRole('button').map((b) => b.textContent)).toEqual(['Journaux', 'Démarrer', 'Arrêter', 'Redémarrer', 'Recharger']);
    fireEvent.click(screen.getByTestId('lhm-svc-restart'));
    fireEvent.click(screen.getByTestId('lhm-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/linux-host-monitor/instances/a/services/nginx.service/action', { method: 'POST', json: { action: 'restart' } }));
    fireEvent.click(within(screen.getByTestId('lhm-svc-row')).getByText('Journaux'));
    await waitFor(() => expect(screen.getByTestId('lhm-journal')).toHaveTextContent('nginx started'));
  });
  it('processus : tri, SIGTERM après confirmation', async () => {
    const { default: Processes } = await import('./tabs/Processes');
    render(<Processes instanceId="a" canAct />);
    await waitFor(() => screen.getByTestId('lhm-proc-row'));
    fireEvent.click(screen.getByTestId('lhm-sort-mem'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/linux-host-monitor/instances/a/processes?sort=mem&limit=20'));
    fireEvent.click(screen.getByTestId('lhm-term'));
    fireEvent.click(screen.getByTestId('lhm-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/linux-host-monitor/instances/a/processes/77/signal', { method: 'POST', json: { signal: 'TERM' } }));
  });
});

describe('Settings', () => {
  it('test de connexion : OS, gestionnaire, sudo, épinglage de la clé d\'hôte ; secrets jamais pré-remplis', async () => {
    const { default: Settings } = await import('./Settings');
    render(<Settings moduleId="linux-host-monitor" instance={{ id: 'a', name: 'web01', enabled: true, status: 'ok', config: { host: '10.0.0.5', username: 'ologicos-mon', authType: 'password', password: '********' } } as never} onClose={() => undefined} />);
    expect(screen.getByTestId('lhm-settings').querySelector('input[type=password]')).toHaveValue('');
    fireEvent.click(screen.getByTestId('lhm-test'));
    await waitFor(() => expect(screen.getByTestId('lhm-test-os')).toHaveTextContent('Ubuntu 22.04 (x86_64)'));
    expect(screen.getByTestId('lhm-test-pm')).toHaveTextContent('apt');
    const body = (apiFetch.mock.calls.find((c) => String(c[0]).endsWith('/test-connection'))![1] as { json: Record<string, unknown> }).json;
    expect(body).toMatchObject({ instanceId: 'a', host: '10.0.0.5', username: 'ologicos-mon' }); expect(body).not.toHaveProperty('password');
    fireEvent.click(screen.getByTestId('lhm-pin-btn'));
    expect(screen.getByTestId('lhm-pin')).toHaveValue('SHA256:abc');
  });
  it('EN : les libellés se traduisent', async () => {
    await getI18n().changeLanguage('en');
    const { default: Settings } = await import('./Settings');
    render(<Settings moduleId="linux-host-monitor" onClose={() => undefined} />);
    expect(screen.getByText('Test SSH connection')).toBeInTheDocument();
    await getI18n().changeLanguage('fr');
  });
});
