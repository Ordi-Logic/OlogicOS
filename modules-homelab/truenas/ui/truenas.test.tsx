import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import type { Snapshot } from './useTruenas';

const pool = (over = {}) => ({
  id: 1, name: 'tank', status: 'ONLINE', healthy: true, size: 1000, allocated: 400, free: 600, pct: 40, fragmentation: 12,
  scan: { function: 'SCRUB', state: 'FINISHED', percentage: 100, errors: 0, start: null, end: '2026-01-01T00:00:00Z' },
  topology: { data: [{ type: 'MIRROR', status: 'ONLINE', disks: ['sda', 'sdb'] }], cache: [], log: [], spare: [], special: [], dedup: [] }, ...over,
});
const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  ts: '2026-01-01T00:00:00Z', status: 'ok',
  system: { version: 'TrueNAS-SCALE-24.04.2', flavor: 'scale', hostname: 'nas-main', cpuModel: 'Xeon', ramTotal: 34359738368, uptimeSec: 90061, load1: 0.4 },
  memory: { total: 34359738368, used: 6e9, arc: 2e9 },
  pools: [pool()], maxTempC: 52, services: [{ id: 1, name: 'cifs', enabled: true, state: 'RUNNING' }, { id: 3, name: 'ssh', enabled: true, state: 'RUNNING' }],
  disks: [{ name: 'sda', model: 'WD Red', serial: 'S1', size: 4e12, type: 'HDD', tempC: 52, pool: 'tank', smart: 'PASSED' }, { name: 'nvme0n1', model: 'Samsung', serial: 'S3', size: 5e11, type: 'NVMe', tempC: 40, pool: null, smart: null }],
  shares: { smb: [{ id: 1, name: 'media', path: '/mnt/tank/media', enabled: true, comment: null }], nfs: [] },
  replication: [{ kind: 'replication', id: 1, name: 'tank→backup', enabled: true, state: 'SUCCESS', lastRun: '2026-01-01T00:00:00Z', error: null }],
  cloudsync: [], alerts: [{ id: 'aaaaaaaa-1', level: 'critical', rawLevel: 'CRITICAL', message: 'Pool is degraded', klass: 'X', dismissed: false, datetime: null }],
  alertCounts: { critical: 1, warning: 0, info: 0, total: 1 }, unavailable: [], ...over,
});
let snapshot = snap();
const apiFetch = vi.fn();

vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useModuleEvents: () => undefined,
  useAuthRole: () => true,
  InstancePicker: () => null,
  useInstances: () => ({ data: [{ id: 'a', name: 'TrueNAS-Main', enabled: true, status: 'ok', config: {} }] }),
}));

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:truenas', fr, true, true);
  i18n.addResourceBundle('en', 'mod:truenas', en, true, true);
  await i18n.changeLanguage('fr');
});

beforeEach(() => {
  snapshot = snap();
  apiFetch.mockReset();
  apiFetch.mockImplementation(async (url: string) => {
    if (url.endsWith('/latest')) return { snapshot };
    if (url.includes('/pool-history')) return { points: [{ pct: 30 }, { pct: 40 }] };
    if (url.endsWith('/datasets')) return { datasets: [
      { id: 'tank', pool: 'tank', type: 'FILESYSTEM', used: 400, available: 600, quota: null, compression: 'lz4', compressRatio: 1.5 },
      { id: 'tank/media', pool: 'tank', type: 'FILESYSTEM', used: 300, available: 600, quota: null, compression: 'zstd', compressRatio: 2 }] };
    if (url.includes('/snapshots')) return { snapshots: [{ id: 'tank/media@auto-1', dataset: 'tank/media', name: 'auto-1', created: '2026-01-01T00:00:00Z', used: 10 }], truncated: false, total: 1 };
    if (url.endsWith('/test-connection')) return { ok: true, flavor: 'scale', version: 'TrueNAS-SCALE-24.04.2', hostname: 'nas-main', cpuModel: 'Xeon', ramTotal: 34359738368, uptimeSec: 90061, insecureTransport: true };
    return { ok: true, id: 'tank@x' };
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
  it('les clés dynamiques (états de pool, niveaux, types, tâches, événements, erreurs) existent', () => {
    for (const k of ['ONLINE', 'DEGRADED', 'FAULTED', 'OFFLINE']) expect(fr.pool.status).toHaveProperty(k);
    for (const k of ['critical', 'warning', 'info']) expect(fr.alerts.level).toHaveProperty(k);
    for (const k of ['HDD', 'SSD', 'NVMe']) expect(fr.disks.type).toHaveProperty(k);
    for (const k of ['SUCCESS', 'FAILED', 'RUNNING']) expect(fr.tasks.state).toHaveProperty(k);
    for (const k of ['pool-degraded', 'disk-high-temp', 'alert-critical']) expect(fr.events).toHaveProperty(k);
    for (const k of ['AUTH', 'TIMEOUT', 'NOT_FOUND', 'invalid_input']) expect(fr.errors).toHaveProperty(k);
  });
});

describe('Widget', () => {
  it('affiche hostname, version, pools, température max et alertes', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    await waitFor(() => expect(screen.getByTestId('truenas-widget-host').textContent).toBe('nas-main'));
    expect(screen.getByTestId('truenas-widget-flavor').textContent).toBe('SCALE');
    expect(screen.getAllByTestId('truenas-widget-pool')).toHaveLength(1);
    expect(screen.getByText('En ligne').className).toContain('text-hud-primary');
    expect(screen.getByTestId('truenas-widget-temp').className).toContain('text-hud-danger'); // > 50 °C
    expect(screen.getByTestId('truenas-widget-alerts').textContent).toContain('1');
  });
  it('pool dégradé : badge ambre', async () => {
    snapshot = snap({ pools: [pool({ status: 'DEGRADED', healthy: false })], status: 'degraded' });
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    await waitFor(() => expect(screen.getAllByText('Dégradé').some((e) => e.className.includes('border-hud-warn text-hud-warn'))).toBe(true));
  });
});

describe('Workspace', () => {
  it('onglets : pools, disques, services (confirmation SSH), alertes', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    await waitFor(() => expect(screen.getByTestId('truenas-version').textContent).toContain('TrueNAS-SCALE-24.04.2'));
    expect(screen.getByTestId('truenas-alert-count').textContent).toContain('1');
    await waitFor(() => expect(screen.getAllByTestId('truenas-dataset-row')).toHaveLength(2));
    expect(screen.getByTestId('truenas-scrub').textContent).toContain('Dernier scrub');

    fireEvent.click(screen.getByRole('tab', { name: 'Disques & SMART' }));
    expect(screen.getAllByTestId('truenas-disk')).toHaveLength(2);

    fireEvent.click(screen.getByRole('tab', { name: 'Partages & Services' }));
    expect(screen.getAllByTestId('truenas-service')).toHaveLength(2);
    fireEvent.click(screen.getAllByRole('button', { name: 'Arrêter' })[1]); // ssh
    expect(screen.getByRole('dialog').textContent).toContain('SSH');
    fireEvent.click(screen.getAllByRole('button', { name: 'Arrêter' }).at(-1)!);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/truenas/instances/a/services/ssh/action', expect.objectContaining({ method: 'POST', json: { action: 'stop' } })));

    fireEvent.click(screen.getByRole('tab', { name: 'Alertes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Acquitter' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/truenas/instances/a/alerts/dismiss', expect.objectContaining({ json: { alertId: 'aaaaaaaa-1' } })));
  });

  it('snapshot : la suppression exige la confirmation et envoie l\'identifiant dans le corps', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    await waitFor(() => screen.getByTestId('truenas-version'));
    fireEvent.click(screen.getByRole('tab', { name: 'Snapshots & Réplication' }));
    await waitFor(() => expect(screen.getAllByTestId('truenas-snapshot-row')).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Supprimer' }));
    expect(apiFetch).not.toHaveBeenCalledWith(expect.stringContaining('/snapshots/delete'), expect.anything());
    fireEvent.click(screen.getAllByRole('button', { name: 'Supprimer' }).at(-1)!);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/truenas/instances/a/snapshots/delete', expect.objectContaining({ json: { snapshotId: 'tank/media@auto-1', confirm: 'tank/media@auto-1' } })));
  });
});

describe('Settings', () => {
  it('teste la connexion, avertit en HTTP et n\'envoie pas de clé vide', async () => {
    const { default: Settings } = await import('./Settings');
    render(<Settings moduleId="truenas" instance={{ id: 'a', name: 'TrueNAS-Main', enabled: true, status: 'ok', config: { baseUrl: 'http://nas.local', apiKey: '********', pollingIntervalSec: 30 } } as never} onClose={() => undefined} />);
    expect(screen.getByRole('note').textContent).toContain('HTTP');
    fireEvent.click(screen.getByRole('button', { name: 'Tester la connexion' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('nas-main'));
    const body = apiFetch.mock.calls.find((c) => String(c[0]).endsWith('/test-connection'))![1] as { json: Record<string, unknown> };
    expect(body.json).not.toHaveProperty('apiKey');
    expect((screen.getByLabelText('Clé d\'API') as HTMLInputElement).value).toBe('');
  });
});
