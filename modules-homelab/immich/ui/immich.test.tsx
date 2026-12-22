import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import type { Snapshot } from './useImmich';

const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  ts: '2026-01-01T00:00:00Z', status: 'ok',
  server: { version: 'v1.130.0', build: null, nodejs: null, ffmpeg: null, licensed: false },
  storage: { sizeBytes: 1000, usedBytes: 400, availableBytes: 600, usagePct: 40 },
  stats: { photos: 1200, videos: 80, usageBytes: 5000, users: [{ userId: 'u', name: 'alice', photos: 1000, videos: 80, usageBytes: 4000, quotaBytes: null }] },
  jobs: [{ name: 'thumbnailGeneration', active: 1, waiting: 4, failed: 2, delayed: 0, paused: 0, isActive: true, isPaused: false }],
  jobTotals: { active: 1, waiting: 4, failed: 2 }, unavailable: [], ...over,
});
let snapshot = snap();
const apiFetch = vi.fn();

vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useModuleEvents: () => undefined,
  useAuthRole: () => true,
  InstancePicker: () => null,
  useInstances: () => ({ data: [{ id: 'a', name: 'Immich-Main', enabled: true, status: 'ok', config: {} }] }),
}));

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:immich', fr, true, true);
  i18n.addResourceBundle('en', 'mod:immich', en, true, true);
  await i18n.changeLanguage('fr');
});

beforeEach(() => {
  snapshot = snap();
  apiFetch.mockReset();
  apiFetch.mockImplementation(async (url: string) => {
    if (url.endsWith('/latest')) return { snapshot };
    if (url.endsWith('/albums')) return { albums: [{ id: 'x', name: 'Vacances', assetCount: 3, shared: false, owner: 'alice', sharedWith: 0, updatedAt: null }] };
    if (url.endsWith('/test-connection')) return { ok: true, version: 'v1.130.0' };
    if (url.includes('/jobs/')) return { ok: true, snapshot };
    return { ok: true };
  });
});

describe('locales', () => {
  it('FR et EN ont exactement les mêmes clés', () => {
    const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v as object, `${p}${k}.`) : [`${p}${k}`]));
    expect(keys(fr).sort()).toEqual(keys(en).sort());
  });
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : /\.tsx?$/.test(f) && !f.includes('.test.') ? [join(d, f)] : []));
  it("aucune couleur hexadécimale en dur dans l'UI du module", () => {
    for (const file of walk(__dirname)) expect(readFileSync(file, 'utf8'), file).not.toMatch(/#[0-9a-fA-F]{3,8}\b(?!\w)/);
  });
  it('toutes les clés statiques utilisées par t(...) existent', () => {
    const has = (o: unknown, path: string) => path.split('.').reduce<unknown>((a, k) => (a && typeof a === 'object' ? (a as Record<string, unknown>)[k] : undefined), o) !== undefined;
    const missing: string[] = [];
    for (const file of walk(__dirname)) for (const m of readFileSync(file, 'utf8').matchAll(/\bt\(\s*'([A-Za-z0-9_.-]+)'/g)) if (!has(fr, m[1])) missing.push(`${file}: ${m[1]}`);
    expect(missing).toEqual([]);
  });
});

describe('Widget', () => {
  it('instance unique : photos, vidéos, stockage', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget mode="single" instanceId="a" />);
    expect(await screen.findByTestId('immich-photos')).toHaveTextContent(/1[\s\u202f\u00a0]?200/);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '40');
  });
});

describe('Workspace', () => {
  it('en-tête : version et vue d’ensemble', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    expect(await screen.findByTestId('immich-version')).toHaveTextContent('v1.130.0');
    expect(await screen.findByTestId('immich-ov-videos')).toHaveTextContent('80');
  });
  it('jobs : pause et purge des échecs avec confirmation', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Jobs' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/immich/instances/a/jobs/thumbnailGeneration', { method: 'POST', json: { command: 'pause' } }));
    fireEvent.click(screen.getByRole('button', { name: 'Purger les échecs' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/immich/instances/a/jobs/thumbnailGeneration', { method: 'POST', json: { command: 'clear-failed' } }));
  });
  it('albums : liste et suppression confirmée', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Albums' }));
    expect(await screen.findByText('Vacances')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Supprimer' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Supprimer' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/immich/instances/a/albums/x', { method: 'DELETE', json: {} }));
  });
});

describe('Settings', () => {
  it('test de connexion : version ; clé jamais pré-remplie ni renvoyée masquée', async () => {
    const { default: Settings } = await import('./Settings');
    const instance = { id: 'a', moduleId: 'immich', name: 'I', enabled: true, status: 'ok', lastSeenAt: null, tags: [], createdAt: '', updatedAt: '', config: { baseUrl: 'http://10.0.0.1:2283', apiKey: '********', pollingIntervalSec: 30 } } as never;
    render(<Settings moduleId="immich" instance={instance} onClose={() => undefined} />);
    expect((document.querySelector('input[type="password"]') as HTMLInputElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Tester la connexion' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Immich v1.130.0');
    const call = apiFetch.mock.calls.find(([u]) => String(u).endsWith('/test-connection'));
    expect(JSON.stringify(call?.[1])).not.toContain('********');
  });
});
