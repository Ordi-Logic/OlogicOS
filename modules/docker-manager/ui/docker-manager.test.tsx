import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import { levelOf, matchesFilter, matchesQuery, portLink, fmtBytes, type Ctr, type Snapshot } from './useDocker';

const NS = 'mod:docker-manager';
const ctr = (o: Partial<Ctr>): Ctr => ({
  id: 'a'.repeat(64), shortId: 'aaaaaaaaaaaa', name: 'web', image: 'nginx', tag: '1.25', state: 'running', status: 'Up 4 days', health: 'none', restartCount: 0, stack: 'shop', service: 'web',
  ports: [{ ip: '0.0.0.0', hostPort: 8080, containerPort: 80, proto: 'tcp' }], networks: [{ name: 'bridge', ip: '172.17.0.2' }], mounts: [], cpuPct: 12.5, memUsed: 100 * 1048576, memLimit: 1024 * 1048576, memPct: 9.8,
  netRx: 1, netTx: 2, blkRead: 3, blkWrite: 4, ...o,
});
const CTRS: Ctr[] = [
  ctr({}),
  ctr({ id: 'b'.repeat(64), shortId: 'bbbbbbbbbbbb', name: 'db', image: 'postgres', tag: '16', health: 'unhealthy', service: 'db', ports: [], restartCount: 3 }),
  ctr({ id: 'c'.repeat(64), shortId: 'cccccccccccc', name: 'old', image: 'busybox', tag: 'latest', state: 'exited', status: 'Exited (0) 3 days ago', stack: '', service: null, ports: [], cpuPct: null, memUsed: null, memPct: null }),
];
const snap = (o: Partial<Snapshot> = {}): Snapshot => ({
  ts: '2026-01-01T00:00:00Z', status: 'ok',
  engine: { version: '27.0.1', apiVersion: '1.47', os: 'Debian 12', osType: 'linux', arch: 'x86_64', kernel: '6.1', storageDriver: 'overlay2', cpus: 4, memTotal: 8 * 1024 ** 3, name: 'h' },
  counts: { total: 3, running: 2, exited: 1, paused: 0, restarting: 0, dead: 0, created: 0, unhealthy: 1 }, stackCount: 1,
  stacks: [{ name: 'shop', total: 2, running: 2, stopped: 0, unhealthy: 1, containerIds: [], services: ['db', 'web'] }, { name: '', total: 1, running: 0, stopped: 1, unhealthy: 0, containerIds: [], services: [] }],
  containers: CTRS, usage: { cpuPct: 100, memUsed: 2 * 1024 ** 3, netRx: 1, netTx: 2 },
  images: [{ id: 'sha256:aa', shortId: 'aa', tags: ['nginx:1.25'], size: 1e8, created: '2026-01-01T00:00:00Z', dangling: false, unused: false }, { id: 'sha256:dd', shortId: 'dd', tags: [], size: 5e7, created: null, dangling: true, unused: true }],
  volumes: [{ name: 'pgdata', driver: 'local', mountpoint: '/var/lib/docker/volumes/pgdata/_data', unused: false }],
  networks: [{ id: 'n1', shortId: 'n1', name: 'shop_default', driver: 'bridge', scope: 'local', internal: false, subnets: ['172.18.0.0/16'], builtin: false }], ...o,
});

const apiFetch = vi.fn();
const sendMsg = vi.fn();
let SNAP: Snapshot = snap();
const ONE = [{ id: 'a', name: 'Docker-Prod', enabled: true, status: 'ok', config: { host: '10.0.0.9' } }];
let INSTANCES: Record<string, unknown>[] = ONE;
let CAN_ACT = true; let IS_ADMIN = false;
let userHandler: ((e: { type: string; moduleId: string; payload: Record<string, unknown> }) => void) | null = null;
vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  sendModuleMessage: (...a: unknown[]) => sendMsg(...a),
  useModuleEvents: () => {},
  useUserEvents: (_m: string, h: typeof userHandler) => { userHandler = h; },
  useAuthRole: (roles: string[]) => (roles.includes('admin') && !roles.includes('operator') ? IS_ADMIN : CAN_ACT),
  useOpenWorkspace: () => vi.fn(),
  useWorkspaceHandoff: () => {},
  InstancePicker: () => null,
  useInstances: () => ({ data: INSTANCES }),
}));

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', NS, fr, true, true);
  i18n.addResourceBundle('en', NS, en, true, true);
  await i18n.changeLanguage('fr');
});
beforeEach(() => {
  SNAP = snap(); INSTANCES = ONE; CAN_ACT = true; IS_ADMIN = false; userHandler = null; apiFetch.mockReset(); sendMsg.mockReset();
  sendMsg.mockResolvedValue({ streamId: 's1' });
  apiFetch.mockImplementation(async (url: string, opts?: { method?: string; json?: Record<string, unknown> }) => {
    if (url.endsWith('/snapshot')) return SNAP;
    if (url.includes('/logs?')) return { truncated: false, lines: [{ stream: 'stdout', ts: '2026-01-01T00:00:00Z', text: 'server started' }, { stream: 'stderr', ts: '2026-01-01T00:00:01Z', text: 'WARN slow query' }, { stream: 'stderr', ts: '2026-01-01T00:00:02Z', text: 'ERROR connection lost' }] };
    if (url.includes('/inspect')) return {
      name: 'web', image: 'nginx:1.25', state: 'running', restartCount: 0, restartPolicy: { name: 'always', maximumRetryCount: 0 }, health: null, mounts: [{ type: 'bind', name: null, source: '/srv/x', destination: '/x', rw: false }],
      networks: [{ name: 'bridge', ip: '172.17.0.2', gateway: null, aliases: [] }], ports: [], labels: { a: 'b' }, cmd: null, workingDir: null, user: null, revealed: url.includes('reveal=true'),
      env: [{ key: 'MODE', value: 'prod', sensitive: false }, { key: 'DB_PASSWORD', value: url.includes('reveal=true') ? 'hunter2' : '********', sensitive: true }], raw: { Id: 'x' },
    };
    if (url.includes('/prune/images') && opts?.json?.dryRun) return { kind: 'images', count: 1, reclaimableBytes: 5e7, approximate: true, items: [] };
    if (url.endsWith('/test-connection')) return { ok: true, engine: { version: '27.0.1', os: 'Debian 12', arch: 'x86_64', cpus: 4, memTotal: 8 * 1024 ** 3 }, containers: { total: 3, running: 2 } };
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
    for (const f of sources()) for (const m of readFileSync(f, 'utf8').matchAll(/\bt\(\s*'([a-zA-Z][\w.-]*)'/g)) if (!have.has(m[1]!)) missing.push(`${f.split('/').pop()}: ${m[1]}`);
    expect(missing).toEqual([]);
  });
  it('clés dynamiques présentes (états, santé, filtres, onglets, événements, champs, codes d\'erreur)', () => {
    const have = new Set(keys(fr));
    const manifest = JSON.parse(readFileSync(join(__dirname, '..', 'module.json'), 'utf8')) as { events: string[]; instanceConfig: { schema: { key: string; label: string }[] } };
    for (const e of manifest.events) expect(have.has(`events.${e.split('.')[1]}`), e).toBe(true);
    for (const f of manifest.instanceConfig.schema) expect(have.has(f.label), f.label).toBe(true);
    for (const k of ['running', 'exited', 'restarting', 'paused', 'dead', 'created']) expect(have.has(`state.${k}`), k).toBe(true);
    for (const k of ['healthy', 'unhealthy', 'starting', 'none']) expect(have.has(`health.${k}`), k).toBe(true);
    for (const k of ['all', 'active', 'stopped', 'unhealthy']) expect(have.has(`filters.${k}`), k).toBe(true);
    for (const k of ['AUTH', 'TIMEOUT', 'CONNECT', 'TLS', 'HOST_KEY', 'PROTOCOL', 'NOT_FOUND', 'CONFLICT', 'FORBIDDEN', 'confirmation_required', 'invalid_container', 'too_many_streams', 'NOT_IN_SWARM', 'NOT_SWARM_MANAGER', 'ALREADY_IN_SWARM', 'last_manager', 'invalid_address', 'invalid_replicas', 'invalid_constraint', 'no_previous_spec', 'invalid_input']) expect(have.has(`errors.${k}`), k).toBe(true);
  });
  it('aucune couleur hexadécimale en dur dans l\'UI du module', () => {
    for (const f of sources()) expect(readFileSync(f, 'utf8'), f).not.toMatch(/#[0-9a-fA-F]{3,8}\b(?![\w-])(?=[^\w]*['"`;)\s])(?<![&\w])/);
  });
  it('seul import du cœur autorisé : @ologicos/sdk', () => {
    for (const f of sources()) expect(readFileSync(f, 'utf8'), f).not.toMatch(/from\s+['"](\.\.\/)+core|@core\//);
  });
});

describe('utilitaires', () => {
  it('filtres, recherche, niveau de log, formats', () => {
    const [web, db, old] = CTRS as [Ctr, Ctr, Ctr];
    expect(CTRS.filter((c) => matchesFilter(c, 'active')).map((c) => c.name)).toEqual(['web', 'db']);
    expect(CTRS.filter((c) => matchesFilter(c, 'stopped')).map((c) => c.name)).toEqual(['old']);
    expect(CTRS.filter((c) => matchesFilter(c, 'unhealthy')).map((c) => c.name)).toEqual(['db']);
    expect(matchesQuery(web, 'NGINX')).toBe(true); expect(matchesQuery(db, 'nginx')).toBe(false); expect(matchesQuery(old, '')).toBe(true);
    expect(levelOf('Fatal error: x')).toBe('error'); expect(levelOf('WARNING disk')).toBe('warn'); expect(levelOf('GET /index 200')).toBe('info');
    expect(fmtBytes(null)).toBe('—'); expect(fmtBytes(1536)).toBe('1.5 KiB');
  });
  it('lien de port : http(s) uniquement, hôte valide, port publié', () => {
    const p = { ip: '0.0.0.0', hostPort: 8080, containerPort: 80, proto: 'tcp' };
    expect(portLink('10.0.0.9', p)).toBe('http://10.0.0.9:8080'); expect(portLink('10.0.0.9', { ...p, hostPort: 8443 })).toBe('https://10.0.0.9:8443');
    expect(portLink(undefined, p)).toBeNull(); expect(portLink('a b', p)).toBeNull(); expect(portLink('h', { ...p, hostPort: null })).toBeNull(); expect(portLink('h', { ...p, proto: 'udp' })).toBeNull();
    expect(portLink('javascript:alert(1)//', p)).toBeNull();
  });
});

describe('Widget', () => {
  it('nom, version, compteurs En cours / Arrêtés / Unhealthy, stacks, jauges CPU & RAM', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    await waitFor(() => expect(screen.getByTestId('dm-widget-name')).toHaveTextContent('Docker-Prod'));
    await waitFor(() => expect(screen.getByTestId('dm-widget-engine')).toHaveTextContent('Docker 27.0.1'));
    expect(screen.getByTestId('dm-widget-engine')).toHaveTextContent('1 stack');
    expect(screen.getByTestId('dm-count-running')).toHaveTextContent('2'); expect(screen.getByTestId('dm-count-stopped')).toHaveTextContent('1'); expect(screen.getByTestId('dm-count-unhealthy')).toHaveTextContent('1');
    const meters = screen.getAllByRole('meter');
    expect(meters).toHaveLength(2);
    expect(meters[0]).toHaveAttribute('aria-valuenow', '25'); // 100 % d'un cœur sur 4 cœurs
    expect(meters[1]).toHaveAttribute('aria-valuenow', '25'); // 2 Gio / 8 Gio
  });
  it('mode compact sans jauges ; hôte hors ligne signalé ; sans instanceId : rien', async () => {
    const { default: Widget } = await import('./Widget');
    SNAP = snap({ status: 'down', error: 'CONNECT' });
    const { unmount } = render(<Widget instanceId="a" mode="single" compact />);
    await waitFor(() => expect(screen.getByTestId('dm-widget-engine')).toHaveTextContent('Hôte hors ligne'));
    expect(screen.queryAllByRole('meter')).toHaveLength(0);
    unmount();
    const r = render(<Widget mode="single" />); expect(r.container).toBeEmptyDOMElement();
  });
});

describe('Workspace — conteneurs & stacks', () => {
  it('en-tête (version, OS, CPU/RAM), vue par stack avec accordéon, liste à plat, filtres et recherche', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    await waitFor(() => expect(screen.getByTestId('dm-badge-version')).toHaveTextContent('Docker 27.0.1'));
    expect(screen.getByTestId('dm-badge-os')).toHaveTextContent('Debian 12'); expect(screen.getByTestId('dm-badge-res')).toHaveTextContent('4 CPU');
    expect(screen.getAllByRole('tab')).toHaveLength(4); // conteneurs, logs, ressources, swarm
    const stacks = screen.getAllByTestId('dm-stack');
    expect(stacks.map((s) => s.getAttribute('data-stack'))).toEqual(['shop', '']); // hors stack en dernier
    expect(within(stacks[0]!).getAllByTestId('dm-row')).toHaveLength(2);
    fireEvent.click(within(stacks[0]!).getByTestId('dm-stack-toggle'));
    expect(within(stacks[0]!).queryAllByTestId('dm-row')).toHaveLength(0);
    fireEvent.click(screen.getByTestId('dm-view-list'));
    expect(screen.queryAllByTestId('dm-stack')).toHaveLength(0); expect(screen.getAllByTestId('dm-row')).toHaveLength(3);
    fireEvent.click(screen.getByTestId('dm-filter-unhealthy'));
    expect(screen.getAllByTestId('dm-row').map((r) => r.getAttribute('data-name'))).toEqual(['db']);
    fireEvent.click(screen.getByTestId('dm-filter-stopped'));
    expect(screen.getAllByTestId('dm-row').map((r) => r.getAttribute('data-name'))).toEqual(['old']);
    fireEvent.click(screen.getByTestId('dm-filter-all'));
    fireEvent.change(screen.getByTestId('dm-search'), { target: { value: 'postgres' } });
    expect(screen.getAllByTestId('dm-row').map((r) => r.getAttribute('data-name'))).toEqual(['db']);
  });
  it('lignes : santé, redémarrages, badge de port cliquable (hôte connu), barres CPU/RAM', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    await waitFor(() => screen.getAllByTestId('dm-row'));
    const web = screen.getAllByTestId('dm-row').find((r) => r.getAttribute('data-name') === 'web')!;
    const link = within(web).getByTestId('dm-port');
    expect(link).toHaveAttribute('href', 'http://10.0.0.9:8080'); expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(within(web).getAllByRole('meter')).toHaveLength(2);
    const db = screen.getAllByTestId('dm-row').find((r) => r.getAttribute('data-name') === 'db')!;
    expect(within(db).getByTestId('dm-health')).toHaveTextContent('Unhealthy'); expect(within(db).getByTestId('dm-restarts')).toHaveTextContent('3');
  });
  it('actions rapides : Restart appelle l\'API ; viewer : boutons désactivés', async () => {
    const { default: Workspace } = await import('./Workspace');
    const { unmount } = render(<Workspace initialInstanceId="a" />);
    await waitFor(() => screen.getAllByTestId('dm-row'));
    const web = screen.getAllByTestId('dm-row').find((r) => r.getAttribute('data-name') === 'web')!;
    fireEvent.click(within(web).getByTestId('dm-restart'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(`/api/modules/docker-manager/a/containers/${'a'.repeat(64)}/restart`, { method: 'POST', json: {} }));
    unmount(); CAN_ACT = false;
    render(<Workspace initialInstanceId="a" />);
    await waitFor(() => screen.getAllByTestId('dm-row'));
    for (const b of screen.getAllByTestId('dm-restart')) expect(b).toBeDisabled();
    expect(screen.getByTestId('dm-prune')).toBeDisabled();
  });
  it('action groupée de stack : redémarrage confirmé puis appel /stacks/<projet>/restart', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    await waitFor(() => screen.getAllByTestId('dm-stack'));
    fireEvent.click(within(screen.getAllByTestId('dm-stack')[0]!).getByTestId('dm-stack-restart'));
    expect(apiFetch).not.toHaveBeenCalledWith(expect.stringContaining('/stacks/'), expect.anything());
    fireEvent.click(screen.getByTestId('dm-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/docker-manager/a/stacks/shop/restart', { method: 'POST', json: {} }));
  });
  it('suppression : le nom exact est exigé, options force / volumes transmises', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    await waitFor(() => screen.getAllByTestId('dm-row'));
    fireEvent.click(within(screen.getAllByTestId('dm-row').find((r) => r.getAttribute('data-name') === 'web')!).getByTestId('dm-remove'));
    expect(screen.getByTestId('dm-confirm')).toBeDisabled();
    fireEvent.change(screen.getByTestId('dm-remove-name'), { target: { value: 'we' } }); expect(screen.getByTestId('dm-confirm')).toBeDisabled();
    fireEvent.change(screen.getByTestId('dm-remove-name'), { target: { value: 'web' } });
    fireEvent.click(screen.getByLabelText('Forcer (arrêt immédiat si en cours)'));
    fireEvent.click(screen.getByTestId('dm-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(`/api/modules/docker-manager/a/containers/${'a'.repeat(64)}/remove`, { method: 'POST', json: { confirm: 'web', force: true, removeVolumes: false } }));
  });
  it('nettoyage des images : estimation affichée, exécution seulement après confirmation', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    await waitFor(() => screen.getByTestId('dm-prune'));
    fireEvent.click(screen.getByTestId('dm-prune'));
    await waitFor(() => expect(screen.getByTestId('dm-prune-estimate')).toHaveTextContent('1 image(s)'));
    expect(apiFetch).not.toHaveBeenCalledWith(expect.stringContaining('/prune/'), expect.objectContaining({ json: expect.objectContaining({ dryRun: false }) }));
    fireEvent.click(screen.getByTestId('dm-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/docker-manager/a/prune/images', { method: 'POST', json: { dryRun: false, confirm: true, all: false } }));
  });
  it('épuration automatique : réglage enregistré, avertissement en mode « inutilisées »', async () => {
    const { default: Workspace } = await import('./Workspace');
    IS_ADMIN = true;
    const prev = apiFetch.getMockImplementation()!;
    apiFetch.mockImplementation(async (url: string, opts?: { method?: string }) => (url.endsWith('/autoprune') && !opts?.method
      ? { mode: 'off', intervalHours: 24, minAgeDays: 7, lastRunAt: null, lastResult: null, targetChanged: false } : prev(url, opts)));
    render(<Workspace initialInstanceId="a" />);
    await waitFor(() => screen.getByTestId('dm-autoprune'));
    fireEvent.click(screen.getByTestId('dm-autoprune'));
    await waitFor(() => screen.getByTestId('dm-auto-mode'));
    expect(screen.queryByText(fr.autoprune.unusedWarning)).toBeNull();
    fireEvent.change(screen.getByTestId('dm-auto-mode'), { target: { value: 'unused' } });
    expect(screen.getByText(fr.autoprune.unusedWarning)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('dm-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/docker-manager/a/autoprune', { method: 'PUT', json: { mode: 'unused', intervalHours: 24, minAgeDays: 7 } }));
  });
  it('inspecteur : variables sensibles masquées ; l\'œil (admin) redemande les valeurs au serveur', async () => {
    const { default: Workspace } = await import('./Workspace');
    IS_ADMIN = true;
    render(<Workspace initialInstanceId="a" />);
    await waitFor(() => screen.getAllByTestId('dm-row'));
    fireEvent.click(within(screen.getAllByTestId('dm-row').find((r) => r.getAttribute('data-name') === 'web')!).getByText('Inspecter', { selector: 'button:not([title])' }));
    await waitFor(() => expect(screen.getByTestId('dm-env')).toHaveTextContent('DB_PASSWORD=********'));
    expect(screen.getByTestId('dm-mounts')).toHaveTextContent('/srv/x'); expect(screen.getByTestId('dm-raw').textContent).not.toContain('hunter2');
    fireEvent.click(screen.getByTestId('dm-reveal'));
    await waitFor(() => expect(screen.getByTestId('dm-env')).toHaveTextContent('DB_PASSWORD=hunter2'));
    expect(apiFetch).toHaveBeenCalledWith(`/api/modules/docker-manager/a/containers/${'a'.repeat(64)}/inspect?reveal=true`);
  });
  it('inspecteur : pas de bouton « œil » pour un non-admin', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    await waitFor(() => screen.getAllByTestId('dm-row'));
    fireEvent.click(within(screen.getAllByTestId('dm-row')[0]!).getByTitle('Inspecter'));
    await waitFor(() => screen.getByTestId('dm-env'));
    expect(screen.queryByTestId('dm-reveal')).toBeNull();
  });
  it('hôte injoignable : bandeau d\'erreur et nettoyage désactivé', async () => {
    SNAP = snap({ status: 'down', error: 'CONNECT' });
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    await waitFor(() => expect(screen.getByTestId('dm-down')).toHaveTextContent('Hôte injoignable'));
    expect(screen.getByTestId('dm-prune')).toBeDisabled();
  });
});

describe('Workspace — ressources', () => {
  it('images (badges Orpheline / Inutilisée), volumes, réseaux avec sous-réseaux ; suppression d\'image confirmée', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    await waitFor(() => screen.getByTestId('dm-tab-resources'));
    fireEvent.click(screen.getByTestId('dm-tab-resources'));
    const imgs = screen.getAllByTestId('dm-image');
    expect(imgs).toHaveLength(2); expect(within(imgs[1]!).getByTestId('dm-badge-dangling')).toBeInTheDocument(); expect(within(imgs[1]!).getByTestId('dm-badge-unused')).toBeInTheDocument();
    expect(within(imgs[0]!).queryByTestId('dm-badge-unused')).toBeNull();
    fireEvent.click(within(imgs[1]!).getByTestId('dm-image-delete'));
    fireEvent.click(screen.getByTestId('dm-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/docker-manager/a/images/remove', { method: 'POST', json: { id: 'sha256:dd', force: false, confirm: true } }));
    fireEvent.click(screen.getByTestId('dm-sub-volumes')); expect(screen.getByTestId('dm-volume')).toHaveTextContent('pgdata');
    fireEvent.click(screen.getByTestId('dm-sub-networks')); expect(screen.getByTestId('dm-network')).toHaveTextContent('172.18.0.0/16');
  });
});

describe('Workspace — logs', () => {
  const openLogs = async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    await waitFor(() => screen.getAllByTestId('dm-row'));
    fireEvent.click(within(screen.getAllByTestId('dm-row').find((r) => r.getAttribute('data-name') === 'web')!).getByTestId('dm-logs'));
    await waitFor(() => expect(screen.getByTestId('dm-console')).toHaveTextContent('server started'));
  };
  it('historique horodaté, recherche, filtre ERROR / WARN+', async () => {
    await openLogs();
    expect(apiFetch).toHaveBeenCalledWith('/api/modules/docker-manager/a/containers/web/logs?tail=200&timestamps=true');
    const con = screen.getByTestId('dm-console');
    fireEvent.click(screen.getByTestId('dm-level-error')); expect(con).toHaveTextContent('ERROR connection lost'); expect(con).not.toHaveTextContent('server started'); expect(con).not.toHaveTextContent('slow query');
    fireEvent.click(screen.getByTestId('dm-level-warn')); expect(con).toHaveTextContent('slow query'); expect(con).toHaveTextContent('connection lost'); expect(con).not.toHaveTextContent('server started');
    fireEvent.click(screen.getByTestId('dm-level-all'));
    fireEvent.change(screen.getByTestId('dm-log-search'), { target: { value: 'STARTED' } });
    expect(con).toHaveTextContent('server started'); expect(con).not.toHaveTextContent('slow query');
  });
  it('suivi en direct : abonnement privé, lignes reçues ajoutées, flux d\'un autre conteneur ignoré, désabonnement à la désactivation', async () => {
    await openLogs();
    fireEvent.click(screen.getByTestId('dm-live'));
    await waitFor(() => expect(sendMsg).toHaveBeenCalledWith('docker-manager', 'docker-manager.logs-subscribe', { instanceId: 'a', containerId: 'web', tail: 200 }));
    await waitFor(() => expect(userHandler).not.toBeNull());
    await act(async () => { await Promise.resolve(); });
    act(() => userHandler!({ type: 'docker-manager.log-line', moduleId: 'docker-manager', payload: { instanceId: 'a', containerId: 'web', streamId: 's1', lines: [{ stream: 'stdout', ts: null, text: 'live line \u001b[31mred\u001b[0m' }] } }));
    expect(screen.getByTestId('dm-console')).toHaveTextContent('live line red');
    act(() => userHandler!({ type: 'docker-manager.log-line', moduleId: 'docker-manager', payload: { instanceId: 'a', containerId: 'db', streamId: 's9', lines: [{ stream: 'stdout', ts: null, text: 'autre conteneur' }] } }));
    expect(screen.getByTestId('dm-console')).not.toHaveTextContent('autre conteneur');
    act(() => userHandler!({ type: 'docker-manager.log-line', moduleId: 'docker-manager', payload: { instanceId: 'a', containerId: 'web', streamId: 's1', ended: true, reason: 'ended' } }));
    expect(screen.getByTestId('dm-log-ended')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('dm-live'));
    await waitFor(() => expect(sendMsg).toHaveBeenCalledWith('docker-manager', 'docker-manager.logs-unsubscribe', { instanceId: 'a', containerId: 'web' }));
  });
  it('copie dans le presse-papiers (lignes filtrées) et téléchargement .log', async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: write }, configurable: true });
    URL.createObjectURL = vi.fn(() => 'blob:x'); URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await openLogs();
    fireEvent.click(screen.getByTestId('dm-level-error'));
    fireEvent.click(screen.getByTestId('dm-log-copy'));
    await waitFor(() => expect(write).toHaveBeenCalledWith('2026-01-01T00:00:02Z ERROR connection lost'));
    fireEvent.click(screen.getByTestId('dm-log-download'));
    expect(click).toHaveBeenCalled();
    click.mockRestore();
  });
});

describe('Settings', () => {
  const inst = (config: Record<string, unknown> = {}) => ({ id: 'a', moduleId: 'docker-manager', name: 'Docker-Prod', enabled: true, config, status: 'ok' as const, lastSeenAt: null, tags: [], createdAt: '', updatedAt: '' });
  it('champs conditionnels selon le mode de connexion', async () => {
    const { default: Settings } = await import('./Settings');
    render(<Settings moduleId="docker-manager" onClose={() => {}} />);
    expect(screen.getByTestId('dm-f-username')).toBeInTheDocument(); expect(screen.getByTestId('dm-f-privateKey')).toBeInTheDocument(); expect(screen.queryByTestId('dm-f-socketPath')).toBeNull(); expect(screen.queryByTestId('dm-f-tls')).toBeNull();
    fireEvent.change(screen.getByTestId('dm-f-authType'), { target: { value: 'password' } });
    expect(screen.getByTestId('dm-f-password')).toHaveAttribute('type', 'password'); expect(screen.queryByTestId('dm-f-privateKey')).toBeNull();
    fireEvent.change(screen.getByTestId('dm-f-connectionType'), { target: { value: 'local-socket' } });
    expect(screen.getByTestId('dm-f-socketPath')).toHaveValue('/var/run/docker.sock'); expect(screen.queryByTestId('dm-f-host')).toBeNull(); expect(screen.queryByTestId('dm-f-username')).toBeNull();
    fireEvent.change(screen.getByTestId('dm-f-connectionType'), { target: { value: 'tcp-proxy' } });
    expect(screen.getByTestId('dm-f-host')).toBeInTheDocument(); expect(screen.getByTestId('dm-f-port')).toHaveValue(2375); expect(screen.queryByTestId('dm-f-username')).toBeNull();
    fireEvent.click(screen.getByTestId('dm-f-tls')); expect(screen.getByTestId('dm-f-port')).toHaveValue(2376); expect(screen.getByTestId('dm-f-tlsKey')).toBeInTheDocument();
  });
  it('secrets jamais pré-remplis ; test de connexion envoie instanceId et affiche version / OS / conteneurs', async () => {
    const { default: Settings } = await import('./Settings');
    render(<Settings moduleId="docker-manager" instance={inst({ connectionType: 'ssh', host: '10.0.0.9', port: 22, username: 'root', authType: 'privateKey', privateKey: '********' })} onClose={() => {}} />);
    expect(screen.getByTestId('dm-f-privateKey')).toHaveValue('');
    fireEvent.click(screen.getByTestId('dm-test'));
    await waitFor(() => expect(screen.getByTestId('dm-test-ok')).toHaveTextContent('Docker 27.0.1'));
    expect(screen.getByTestId('dm-test-result')).toHaveTextContent('Debian 12'); expect(screen.getByTestId('dm-test-result')).toHaveTextContent('2 conteneur(s) en cours sur 3');
    const body = apiFetch.mock.calls.find((c) => String(c[0]).endsWith('/test-connection'))![1].json as Record<string, unknown>;
    expect(body).toMatchObject({ instanceId: 'a', connectionType: 'ssh', host: '10.0.0.9', username: 'root' }); expect(body.privateKey).toBeUndefined();
  });
  it('création : validation, puis POST /api/instances avec la configuration', async () => {
    const { default: Settings } = await import('./Settings');
    const onClose = vi.fn();
    render(<Settings moduleId="docker-manager" onClose={onClose} />);
    const save = screen.getByText('Enregistrer'); expect(save).toBeDisabled();
    fireEvent.change(screen.getByTestId('dm-f-instanceName'), { target: { value: 'Docker-Media' } });
    fireEvent.change(screen.getByTestId('dm-f-host'), { target: { value: '10.0.0.5' } });
    fireEvent.change(screen.getByTestId('dm-f-username'), { target: { value: 'root' } });
    expect(save).toBeDisabled(); // clé privée requise
    fireEvent.change(screen.getByTestId('dm-f-privateKey'), { target: { value: 'KEY' } });
    expect(save).toBeEnabled(); fireEvent.click(save);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(apiFetch).toHaveBeenCalledWith('/api/instances', { method: 'POST', json: { moduleId: 'docker-manager', name: 'Docker-Media', config: expect.objectContaining({ connectionType: 'ssh', host: '10.0.0.5', port: 22, username: 'root', authType: 'privateKey', privateKey: 'KEY', pollingIntervalSec: 15 }) } });
  });
  it('épinglage de la clé d\'hôte : récupération puis utilisation', async () => {
    apiFetch.mockImplementation(async (url: string) => (url.endsWith('/host-key') ? { ok: true, sha256: 'SHA256:abc' } : { ok: true }));
    const { default: Settings } = await import('./Settings');
    render(<Settings moduleId="docker-manager" onClose={() => {}} />);
    fireEvent.change(screen.getByTestId('dm-f-host'), { target: { value: '10.0.0.5' } });
    fireEvent.click(screen.getByTestId('dm-fetch-pin'));
    await waitFor(() => screen.getByTestId('dm-use-pin'));
    fireEvent.click(screen.getByTestId('dm-use-pin'));
    expect(screen.getByTestId('dm-f-pin')).toHaveValue('SHA256:abc');
  });
});

describe('Workspace — modification d\'un conteneur', () => {
  const id = 'a'.repeat(64);
  const open = async (responses: (url: string) => unknown) => {
    const fallback = apiFetch.getMockImplementation()!;
    apiFetch.mockImplementation(async (url: string, opts?: unknown) => responses(url) ?? fallback(url, opts));
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    await waitFor(() => screen.getAllByTestId('dm-row'));
    fireEvent.click(within(screen.getAllByTestId('dm-row').find((r) => r.getAttribute('data-name') === 'web')!).getByTestId('dm-edit'));
  };
  it('formulaire pré-rempli, secret masqué renvoyé tel quel, envoi vers /update', async () => {
    await open((url) => (url.endsWith('/config') ? {
      id, name: 'web', savedStack: null, image: 'nginx:1.25', restartPolicy: 'always', networkMode: 'shop_default',
      ports: [{ hostPort: 8080, containerPort: 80, protocol: 'tcp', hostIp: '' }], volumes: [],
      env: [{ key: 'DB_PASSWORD', value: '********', isSecret: true }], memoryLimitMb: null, cpuLimit: null,
    } : url.endsWith('/update') ? { deployId: 'd1' } : undefined));
    await waitFor(() => expect(screen.getByTestId('dm-dc-image')).toHaveValue('nginx:1.25'));
    fireEvent.change(screen.getByTestId('dm-dc-image'), { target: { value: 'nginx:1.27' } });
    fireEvent.click(screen.getByTestId('dm-dc-submit'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(`/api/modules/docker-manager/a/containers/${id}/update`, { method: 'POST', json: {
      name: 'web', image: 'nginx:1.27', pullPolicy: 'if-not-present', restartPolicy: 'always', autoStart: true, networkMode: 'shop_default',
      ports: [{ hostPort: 8080, containerPort: 80, protocol: 'tcp' }], volumes: [], env: [{ key: 'DB_PASSWORD', value: '********', isSecret: true }],
    } }));
    await waitFor(() => screen.getByTestId('dm-console'));
  });
  it('conteneur d\'une stack enregistrée : ouvre le Compose, nom verrouillé, redéploie la stack', async () => {
    await open((url) => (url.endsWith('/config') ? { id, name: 'web', savedStack: 'shop' }
      : url.endsWith('/stacks/saved/shop') ? { stackName: 'shop', composeYaml: 'services: {}', env: [{ key: 'PW', value: '********', isSecret: true }] }
      : url.endsWith('/stacks/deploy') ? { deployId: 'd2' } : undefined));
    await waitFor(() => expect(screen.getByTestId('dm-cs-yaml')).toHaveValue('services: {}'));
    expect(screen.getByTestId('dm-cs-name')).toHaveAttribute('readonly');
    fireEvent.click(screen.getByTestId('dm-cs-submit'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/docker-manager/a/stacks/deploy', { method: 'POST', json: { stackName: 'shop', composeYaml: 'services: {}', envVars: [{ key: 'PW', value: '********', isSecret: true }] } }));
  });
});

describe('Workspace — Swarm', () => {
  const SW_ACTIVE = { state: 'active', active: true, isManager: true, nodeId: 'n1', nodeAddr: '10.0.0.9', clusterId: 'c'.repeat(25), nodes: 2, managers: 1, autolock: false, remoteManagers: [], nodeCount: 2, nodesDown: 1, downNodes: ['w1'], serviceCount: 2, servicesDegraded: 1, degradedServices: ['web'] };
  const SW_NONE = { state: 'inactive', active: false, isManager: false, nodeId: null, nodeAddr: null, clusterId: null, nodes: null, managers: null, autolock: false, remoteManagers: [] };
  const NODES = [
    { id: 'n1', hostname: 'm1', role: 'manager', availability: 'active', state: 'ready', addr: '10.0.0.9', leader: true, reachability: 'reachable', labels: {}, engineVersion: '27.0.1', os: 'linux', arch: 'x86_64', cpus: 4, memBytes: 8e9 },
    { id: 'n2', hostname: 'w1', role: 'worker', availability: 'active', state: 'down', addr: '10.0.0.10', leader: false, reachability: null, labels: {}, engineVersion: '27.0.1', os: 'linux', arch: 'x86_64', cpus: 2, memBytes: 4e9 },
  ];
  const SVCS = [
    { id: 's1', name: 'web', stack: 'shop', image: 'nginx:1.25', mode: 'replicated', replicas: 3, desired: 3, running: 1, degraded: true, ports: [{ published: 8080, target: 80, protocol: 'tcp', mode: 'ingress' }], updatedAt: null, updateState: null, rollbackable: true },
    { id: 's2', name: 'agent', stack: null, image: 'agent:1', mode: 'global', replicas: null, desired: 2, running: 2, degraded: false, ports: [], updatedAt: null, updateState: null, rollbackable: false },
  ];
  const open = async (sw: unknown) => {
    SNAP = snap({ swarm: sw as Snapshot['swarm'] });
    const fallback = apiFetch.getMockImplementation()!;
    apiFetch.mockImplementation(async (url: string, opts?: unknown) => {
      if (url.endsWith('/swarm/nodes')) return { nodes: NODES };
      if (url.endsWith('/swarm/services')) return { services: SVCS };
      if (url.endsWith('/swarm/stacks')) return { stacks: [{ name: 'shop', services: 1, degraded: 1 }] };
      if (url.includes('/tasks')) return { tasks: [{ id: 't1', nodeId: 'n2', slot: 1, state: 'failed', desired: 'running', message: 'task failed', error: 'no suitable node', image: 'nginx:1.25', updatedAt: null }] };
      if (url.includes('/swarm/services/s1/logs')) return { truncated: false, lines: [{ stream: 'stdout', text: 'listening' }] };
      if (url.endsWith('/swarm/stacks/deploy')) return { ok: true, project: 'shop', services: [{ name: 'shop_web', action: 'created', ok: true }], orphans: [] };
      if (url.endsWith('/swarm/secrets')) return { secrets: [{ id: 'sc1', name: 'dbpass', labels: {}, createdAt: '2026-01-01T00:00:00Z' }] };
      if (url.endsWith('/swarm/form')) return { ok: true, clusterId: 'c', managerAddr: '10.0.0.9:2377', results: [{ instanceId: 'a', name: 'Docker-Prod', role: 'manager', status: 'initialized' }, { instanceId: 'b', name: 'Docker-B', role: 'worker', status: 'joined' }] };
      return fallback(url, opts);
    });
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    await waitFor(() => screen.getByTestId('dm-tab-swarm'));
    fireEvent.click(screen.getByTestId('dm-tab-swarm'));
  };

  it('hors swarm : état inactif, init (avec confirmation) et assistant ; pas de sous-onglets', async () => {
    await open(SW_NONE);
    expect(screen.getByTestId('sw-state')).toHaveTextContent('Hors swarm');
    expect(screen.queryByTestId('sw-tab-nodes')).toBeNull();
    fireEvent.click(screen.getByTestId('sw-init'));
    fireEvent.change(screen.getByTestId('sw-init-adv'), { target: { value: '10.0.0.9' } });
    fireEvent.click(screen.getByTestId('dm-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/docker-manager/a/swarm/init', { method: 'POST', json: { advertiseAddr: '10.0.0.9' } }));
  });

  it('worker : note vers le manager, aucun onglet de gestion', async () => {
    await open({ ...SW_NONE, state: 'active', active: true, remoteManagers: [{ nodeId: 'x', addr: '10.0.0.1:2377' }], clusterId: 'c1' });
    expect(screen.getByTestId('sw-worker-note')).toHaveTextContent('10.0.0.1:2377');
    expect(screen.queryByTestId('sw-form')).toBeNull();
    expect(screen.getByTestId('sw-leave')).toBeInTheDocument();
  });

  it('assistant : instances à joindre avec rôle, résultat par instance, aucun jeton affiché', async () => {
    INSTANCES = [...ONE, { id: 'b', name: 'Docker-B', enabled: true, status: 'ok', config: { host: '10.0.0.10' } }];
    await open(SW_NONE);
    fireEvent.click(screen.getByTestId('sw-form'));
    const rows = screen.getAllByTestId('sw-wiz-inst');
    expect(rows).toHaveLength(1); expect(rows[0]).toHaveTextContent('Docker-B');
    fireEvent.change(within(rows[0]!).getByTestId('sw-wiz-role'), { target: { value: 'worker' } });
    fireEvent.click(screen.getByTestId('sw-wiz-submit'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/docker-manager/a/swarm/form', { method: 'POST', json: { advertiseAddr: undefined, autolock: false, joins: [{ instanceId: 'b', role: 'worker' }] } }));
    const res = await screen.findByTestId('sw-wiz-results');
    expect(res).toHaveTextContent('swarm initialisé'); expect(res).toHaveTextContent('a rejoint');
    expect(document.body.textContent).not.toMatch(/SWMTKN/);
  });

  it('manager : badge d\'alerte, nœuds (drain, promotion), suppression avec nom retapé', async () => {
    await open(SW_ACTIVE);
    expect(screen.getByTestId('dm-swarm-alert')).toHaveTextContent('2');
    expect(screen.getByTestId('sw-cluster')).toHaveTextContent('cccccccccccc');
    fireEvent.click(screen.getByTestId('sw-tab-nodes'));
    const nodes = await screen.findAllByTestId('sw-node');
    expect(nodes).toHaveLength(2); expect(nodes[0]).toHaveTextContent('leader');
    fireEvent.click(within(nodes[1]!).getByTestId('sw-node-avail'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/docker-manager/a/swarm/nodes/n2/update', { method: 'POST', json: { availability: 'drain' } }));
    fireEvent.click(within(nodes[1]!).getByTestId('sw-node-role'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/docker-manager/a/swarm/nodes/n2/update', { method: 'POST', json: { role: 'manager' } }));
    fireEvent.click(within(nodes[1]!).getByTestId('sw-node-remove'));
    expect(screen.getByTestId('dm-confirm')).toBeDisabled();
    fireEvent.change(screen.getByTestId('sw-confirm-input'), { target: { value: 'w1' } });
    fireEvent.click(screen.getByTestId('dm-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/docker-manager/a/swarm/nodes/n2/remove', { method: 'POST', json: { confirm: 'w1' } }));
  });

  it('services : réplicas désirés/en cours, scale, rollback, détail (tâches, logs), création validée', async () => {
    await open(SW_ACTIVE);
    fireEvent.click(screen.getByTestId('sw-tab-services'));
    const svcs = await screen.findAllByTestId('sw-service');
    expect(within(svcs[0]!).getByTestId('sw-replicas')).toHaveTextContent('1/3');
    expect(within(svcs[1]!).queryByTestId('sw-svc-scale')).toBeNull(); // service global : pas de scale
    expect(within(svcs[1]!).getByTestId('sw-svc-rollback')).toBeDisabled();
    fireEvent.click(within(svcs[0]!).getByTestId('sw-svc-scale'));
    fireEvent.change(screen.getByTestId('sw-scale-input'), { target: { value: '5' } });
    fireEvent.click(screen.getByTestId('dm-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/docker-manager/a/swarm/services/s1/scale', { method: 'POST', json: { replicas: 5 } }));
    fireEvent.click(within(svcs[0]!).getByTestId('sw-svc-rollback'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/docker-manager/a/swarm/services/s1/rollback', { method: 'POST', json: {} }));
    fireEvent.click(within(svcs[0]!).getByText('web'));
    expect(await screen.findByTestId('sw-task')).toHaveTextContent('no suitable node');
    fireEvent.click(screen.getByTestId('sw-svc-logs'));
    expect(await screen.findByTestId('sw-logs')).toHaveTextContent('listening');
  });

  it('création de service : ports et variables validés côté client puis envoyés normalisés', async () => {
    await open(SW_ACTIVE);
    fireEvent.click(screen.getByTestId('sw-tab-services'));
    await screen.findAllByTestId('sw-service');
    fireEvent.click(screen.getByTestId('sw-svc-new'));
    fireEvent.change(screen.getByTestId('sw-svc-name'), { target: { value: 'api' } });
    fireEvent.change(screen.getByTestId('sw-svc-image'), { target: { value: 'nginx:1.27' } });
    fireEvent.change(screen.getByTestId('sw-svc-ports'), { target: { value: 'abc' } });
    expect(screen.getByTestId('sw-svc-submit')).toBeDisabled();
    fireEvent.change(screen.getByTestId('sw-svc-ports'), { target: { value: '8081:80, 53:53/udp' } });
    fireEvent.change(screen.getByTestId('sw-svc-replicas'), { target: { value: '2' } });
    fireEvent.click(screen.getByTestId('sw-svc-submit'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/docker-manager/a/swarm/services', { method: 'POST', json: {
      name: 'api', image: 'nginx:1.27', mode: 'replicated', replicas: 2, ports: [{ published: 8081, target: 80 }, { published: 53, target: 53, protocol: 'udp' }], env: [], networks: [], constraints: [] } }));
  });

  it('suppression de service : nom exact requis ; viewer : actions désactivées', async () => {
    await open(SW_ACTIVE);
    fireEvent.click(screen.getByTestId('sw-tab-services'));
    const svcs = await screen.findAllByTestId('sw-service');
    fireEvent.click(within(svcs[0]!).getByTestId('sw-svc-remove'));
    expect(screen.getByTestId('dm-confirm')).toBeDisabled();
    fireEvent.change(screen.getByTestId('sw-confirm-input'), { target: { value: 'web' } });
    fireEvent.click(screen.getByTestId('dm-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/docker-manager/a/swarm/services/s1/remove', { method: 'POST', json: { confirm: 'web' } }));
  });

  it('lecture seule : aucune mutation possible', async () => {
    CAN_ACT = false;
    await open(SW_ACTIVE);
    fireEvent.click(screen.getByTestId('sw-tab-services'));
    const svcs = await screen.findAllByTestId('sw-service');
    for (const id of ['sw-svc-scale', 'sw-svc-restart', 'sw-svc-remove']) expect(within(svcs[0]!).getByTestId(id)).toBeDisabled();
    expect(screen.getByTestId('sw-svc-new')).toBeDisabled();
  });

  it('stacks : validation puis déploiement, résultat par service ; secrets : valeur jamais relue', async () => {
    await open(SW_ACTIVE);
    fireEvent.click(screen.getByTestId('sw-tab-stacks'));
    expect(await screen.findByTestId('sw-stack')).toHaveTextContent('shop');
    fireEvent.change(screen.getByTestId('sw-stack-name'), { target: { value: 'shop' } });
    fireEvent.change(screen.getByTestId('sw-stack-yaml'), { target: { value: 'services:\n  web:\n    image: nginx\n' } });
    fireEvent.click(screen.getByTestId('sw-stack-deploy'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/docker-manager/a/swarm/stacks/deploy', { method: 'POST', json: { stackName: 'shop', composeYaml: 'services:\n  web:\n    image: nginx\n', envVars: [] } }));
    expect(await screen.findByTestId('sw-stack-result')).toHaveTextContent('shop_web');
    fireEvent.click(screen.getByTestId('sw-tab-resources'));
    expect(await screen.findByTestId('sw-res')).toHaveTextContent('dbpass');
    expect(document.body.textContent).not.toMatch(/hunter2/);
  });
});
