import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import type { Snapshot } from './useMongo';

const ops = { insert: 12, query: 40, update: 3, delete: 0, command: 5, getmore: 0 };
const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  ts: '2026-01-01T00:00:00Z', status: 'ok', version: '7.0.5', process: 'mongod', uptimeSec: 90000, host: 'h', storageEngine: 'wiredTiger', role: 'PRIMARY',
  connections: { current: 10, available: 90, pct: 10 }, mem: { residentMb: 512, virtualMb: 2048 },
  cache: { usedB: 500, maxB: 1000, pct: 50, dirtyB: 1, dirtyPages: 3 }, ops, net: { inBps: 100, outBps: 200 },
  replicaSet: { name: 'rs0', primary: 'a:27017', maxLagSec: 12, members: [{ name: 'a:27017', state: 'PRIMARY', up: true, self: true, lagSec: null, uptimeSec: 1, pingMs: 0 }, { name: 'b:27017', state: 'SECONDARY', up: true, self: false, lagSec: 12, uptimeSec: 1, pingMs: 1 }] },
  databases: [], totals: { databases: 0, sizeOnDisk: 0, dataSize: 0, indexSize: 0, collections: 0, objects: 0 }, slowOps: [], alerts: [], ...over,
});
const apiFetch = vi.fn();
let readOnlyMode = true;

vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useModuleEvents: () => undefined,
  useAuthRole: () => true,
  InstancePicker: () => null,
  useInstances: () => ({ data: [{ id: 'a', name: 'Mongo-Core', enabled: true, status: 'ok', config: { slowOpSec: 2 } }] }),
}));

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:mongodb-manager', fr, true, true);
  i18n.addResourceBundle('en', 'mod:mongodb-manager', en, true, true);
  await i18n.changeLanguage('fr');
});

beforeEach(() => {
  apiFetch.mockReset();
  readOnlyMode = true;
  apiFetch.mockImplementation(async (url: string, opts?: { method?: string; json?: unknown }) => {
    if (url.endsWith('/latest')) return { snapshot: snap(), readOnlyMode };
    if (url.includes('/history')) return { samples: [{ ts: 't1', ops, cachePct: 50, connPct: 10, connections: 10 }, { ts: 't2', ops, cachePct: 51, connPct: 10, connections: 10 }] };
    if (url.endsWith('/databases')) return { databases: [{ name: 'app' }] };
    if (url.endsWith('/collections')) return { collections: [{ name: 'users', type: 'collection', count: 3, sizeB: 1, storageB: 1, indexB: 1, indexes: 1 }] };
    if (url.endsWith('/indexes') && opts?.method !== 'POST') return { indexes: [{ name: '_id_', key: { _id: 1 }, unique: true, sparse: false, ttl: null, partial: false, sizeB: 4096 }, { name: 'email_1', key: { email: 1 }, unique: false, sparse: false, ttl: null, partial: false, sizeB: 8192 }] };
    if (url.endsWith('/ops')) return { ops: [{ opid: 7, ns: 'app.users', op: 'query', type: 'op', desc: null, secs: 5, waiting: false, planSummary: 'COLLSCAN', client: '1.2.3.4:5', command: null }] };
    if (url.endsWith('/query')) return (opts?.json as { explain?: boolean }).explain
      ? { explain: { stage: 'COLLSCAN', collScan: true, usesIndex: false, stages: ['COLLSCAN'], indexName: null, nReturned: 1, totalDocsExamined: 999, totalKeysExamined: 0, executionTimeMillis: 4 } }
      : { documents: [{ _id: '1', name: 'Ada' }], count: 1, truncated: false };
    return { ok: true };
  });
});

describe('locales', () => {
  it('FR et EN ont exactement les mêmes clés', () => {
    const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v as object, `${p}${k}.`) : [`${p}${k}`]));
    expect(keys(fr).sort()).toEqual(keys(en).sort());
  });
  it('aucune couleur hexadécimale en dur dans l\'UI du module', () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : f.endsWith('.tsx') && !f.includes('.test.') ? [join(d, f)] : []));
    for (const file of walk(__dirname)) expect(readFileSync(file, 'utf8'), file).not.toMatch(/#[0-9a-fA-F]{3,8}\b(?!\w)/);
  });
});

describe('Widget', () => {
  it('instance unique : débit, cache, replica set, badge lecture seule', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    expect(await screen.findByTestId('mongo-ops-total')).toHaveTextContent('55'); // insert+query+update+delete
    expect(screen.getByTestId('mongo-readonly')).toHaveTextContent('LECTURE SEULE');
    expect(screen.getByTestId('mongo-widget-rs')).toHaveTextContent('RS rs0 : 2/2');
    expect(screen.getByRole('meter', { name: 'Cache WiredTiger' })).toHaveAttribute('aria-valuenow', '50');
  });
  it('pas de badge quand le mode lecture-écriture est actif', async () => {
    readOnlyMode = false;
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    await screen.findByTestId('mongo-ops-total');
    expect(screen.queryByTestId('mongo-readonly')).toBeNull();
  });
});

describe('Workspace', () => {
  it('en-tête (version, mode) et onglet vue d\'ensemble avec topologie', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    expect(await screen.findByTestId('mongo-overview')).toBeInTheDocument();
    expect(screen.getByTestId('mongo-version')).toHaveTextContent('7.0.5');
    expect(screen.getByTestId('mongo-mode')).toHaveTextContent('MODE LECTURE SEULE');
    expect(screen.getAllByTestId('mongo-member')).toHaveLength(2);
    expect(screen.getByTestId('mongo-ops-insert')).toBeInTheDocument();
  });

  it('explorateur : exécution puis Explain Plan COLLSCAN', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: /Explorateur/ }));
    fireEvent.click(await screen.findByRole('button', { name: /app/ }));
    fireEvent.click(await screen.findByRole('button', { name: /users/ }));
    fireEvent.click(await screen.findByTestId('mongo-run'));
    expect(await screen.findByTestId('mongo-results')).toHaveTextContent('Ada');
    fireEvent.click(screen.getByTestId('mongo-explain-btn'));
    expect(await screen.findByTestId('mongo-explain-stage')).toHaveTextContent('COLLSCAN');
    expect(screen.getByTestId('mongo-explain-docs')).toHaveTextContent('999');
  });

  it('index : création et suppression désactivées en lecture seule', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Index' }));
    fireEvent.change(await screen.findByTestId('mongo-pick-db'), { target: { value: 'app' } });
    await waitFor(() => expect(screen.getByRole('option', { name: 'users' })).toBeInTheDocument());
    fireEvent.change(screen.getByTestId('mongo-pick-coll'), { target: { value: 'users' } });
    await screen.findAllByTestId('mongo-index-row');
    expect(screen.getByTestId('mongo-index-create')).toBeDisabled();
    expect(screen.getByTestId('mongo-index-drop')).toBeDisabled();
  });

  it('opérations actives : Kill Op désactivé en lecture seule, confirmation en deux temps sinon', async () => {
    const { default: Workspace } = await import('./Workspace');
    const { unmount } = render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: /Opérations actives/ }));
    expect(await screen.findByTestId('mongo-kill')).toBeDisabled();
    unmount();

    readOnlyMode = false;
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: /Opérations actives/ }));
    await waitFor(() => expect(screen.getByTestId('mongo-mode')).toHaveTextContent('LECTURE-ÉCRITURE'));
    const kill = await screen.findByTestId('mongo-kill');
    await waitFor(() => expect(kill).not.toBeDisabled());
    fireEvent.click(kill);
    expect(kill).toHaveTextContent('Confirmer');
    expect(apiFetch).not.toHaveBeenCalledWith(expect.stringContaining('/ops/kill'), expect.anything());
    fireEvent.click(kill);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('/ops/kill'), expect.objectContaining({ json: { opid: 7, confirm: 7 } })));
  });
});

describe('Settings', () => {
  it('création depuis le scanner : nom et URI pré-remplis, URI visible pour y ajouter les identifiants', async () => {
    const { default: Settings } = await import('./Settings');
    const { container } = render(<Settings moduleId="mongodb-manager" instance={null} defaults={{ name: 'MongoDB (192.168.40.146)', config: { connectionUri: 'mongodb://192.168.40.146:27017' } }} onClose={() => undefined} />);
    expect(screen.getByDisplayValue('MongoDB (192.168.40.146)')).toBeTruthy();
    expect((screen.getByDisplayValue('mongodb://192.168.40.146:27017') as HTMLInputElement).type).toBe('text');
    expect(container.querySelector('input[type="password"]')).toBeNull();
  });
  it('URI jamais pré-remplie, test de connexion, enregistrement sans URI vide', async () => {
    apiFetch.mockImplementation(async (url: string) => (url.endsWith('/test-connection') ? { ok: true, version: '7.0.5', storageEngine: 'wiredTiger', role: 'PRIMARY', ms: 3 } : { ok: true }));
    const { default: Settings } = await import('./Settings');
    const onClose = vi.fn();
    render(<Settings moduleId="mongodb-manager" instance={{ id: 'a', moduleId: 'mongodb-manager', name: 'Mongo-Core', enabled: true, config: { connectionUri: '********', readOnlyMode: true }, status: 'ok', lastSeenAt: null, tags: [], createdAt: '', updatedAt: '' }} onClose={onClose} />);
    const uri = screen.getByPlaceholderText('Laisser vide pour conserver l\'URI enregistrée') as HTMLInputElement;
    expect(uri.value).toBe('');
    fireEvent.click(screen.getByTestId('mongo-test'));
    expect(await screen.findByTestId('mongo-test-result')).toHaveTextContent('MongoDB 7.0.5');
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const patch = apiFetch.mock.calls.find((c) => String(c[1]?.method) === 'PATCH');
    expect(patch?.[1].json.config).not.toHaveProperty('connectionUri');
    expect(patch?.[1].json.config.readOnlyMode).toBe(true);
  });
  it('création : URI obligatoire et validée', async () => {
    const { default: Settings } = await import('./Settings');
    render(<Settings moduleId="mongodb-manager" instance={null} onClose={() => undefined} />);
    expect(screen.getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/URI de connexion/), { target: { value: 'http://x' } });
    expect(screen.getByText(/mongodb:\/\//)).toBeInTheDocument();
  });
});
