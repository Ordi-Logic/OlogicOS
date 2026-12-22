import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import type { Snapshot } from './useBackup';
import { examples } from './tabs/Integration';
import Widget from './Widget';
import Workspace from './Workspace';
import Settings from './Settings';

const asset = (over: Record<string, unknown>) => ({
  assetId: 'vm/100', name: 'vm/100', assetType: 'vm', source: 'pbs', store: 'main', state: 'healthy', reason: null, rpoAgeH: 2, lastSuccessAt: '2026-12-13T10:00:00Z',
  lastRunAt: '2026-12-13T10:00:00Z', lastRunStatus: 'ok', restorePoints: 3, sizeBytes: 5000, verifyState: 'ok', lastVerifyAt: null, ...over,
});
const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  ts: '2026-12-13T12:00:00Z', status: 'degraded', maxBackupAgeHours: 26,
  assets: [asset({}), asset({ assetId: 'ct/102', name: 'ct/102', state: 'failed', lastRunStatus: 'failed', verifyState: 'none' }), asset({ assetId: 'vm/103', name: 'vm/103', state: 'stale', reason: 'age', rpoAgeH: 40 })] as Snapshot['assets'],
  jobs: [{ jobId: 'UPID:pbs:1:1:1:1:backup:x:r:', kind: 'backup', status: 'failed', source: 'pbs', store: 'main', assetId: 'ct/102', startedAt: '2026-12-13T11:00:00Z', endedAt: '2026-12-13T11:00:10Z', durationSec: 10, error: 'no space left on device' },
    { jobId: 'j2', kind: 'verify', status: 'ok', source: 'pbs', store: 'main', assetId: null, startedAt: '2026-12-13T09:00:00Z', endedAt: null, durationSec: 30, error: null }],
  datastores: [{ store: 'main', totalB: 1000, usedB: 860, availB: 140, usedPct: 86, dedupFactor: 14.2, lastGcAt: '2026-12-13T07:00:00Z', alert: true }],
  summary: { total: 3, healthy: 1, warning: 0, stale: 1, failed: 1, protected: 1 }, lastSuccessAt: '2026-12-13T10:00:00Z', unavailable: [], ...over,
});
let snapshot = snap();
let provider = 'pbs';
const apiFetch = vi.fn();

vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useModuleEvents: () => undefined,
  useAuthRole: () => true,
  InstancePicker: () => null,
  useInstances: () => ({ data: [{ id: 'a', name: 'PBS-Main', enabled: true, status: 'ok', config: { providerType: provider } }] }),
}));

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:backup-monitor', fr, true, true);
  i18n.addResourceBundle('en', 'mod:backup-monitor', en, true, true);
  await i18n.changeLanguage('fr');
});
beforeEach(() => {
  snapshot = snap(); provider = 'pbs'; apiFetch.mockReset();
  apiFetch.mockImplementation(async (url: string) => {
    if (url.endsWith('/latest')) return { snapshot };
    if (url.includes('/jobs/log')) return { lines: ['TASK ERROR: boom'] };
    if (url.endsWith('/test-connection')) return { ok: true, version: '3.3' };
    return { ok: true };
  });
});

describe('Widget', () => {
  it('affiche conformité ambre/rouge, déduplication et dernière réussite', async () => {
    render(<Widget instanceId="a" mode="single" />);
    expect(await screen.findByTestId('backup-compliance')).toHaveTextContent('1 OK • 1 Obsolète(s) • 1 Échec(s)');
    expect(screen.getByText(/Dedup 14\.2x/)).toBeInTheDocument();
  });
  it('affiche « N / N Protégés » quand tout est conforme', async () => {
    snapshot = snap({ summary: { total: 18, healthy: 18, warning: 0, stale: 0, failed: 0, protected: 18 } });
    render(<Widget instanceId="a" mode="single" />);
    expect(await screen.findByTestId('backup-compliance')).toHaveTextContent('18 / 18 Protégés');
  });
});

describe('Workspace', () => {
  it('KPI, matrice RPO, filtre et lancement d\'une vérification après confirmation', async () => {
    render(<Workspace initialInstanceId="a" />);
    expect(await screen.findByTestId('kpi-protected')).toHaveTextContent('1 / 3');
    expect(screen.getByTestId('kpi-dedup')).toHaveTextContent('14.2x');
    expect(screen.getAllByTestId('backup-badge').map((b) => b.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('Obsolète > 26 h'), expect.stringContaining('Échec')]));
    fireEvent.click(screen.getByRole('button', { name: /^Échec \(1\)/ }));
    expect(screen.getAllByTestId('backup-badge')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: "Vérifier l'intégrité" }));
    expect(apiFetch).not.toHaveBeenCalledWith(expect.stringContaining('/verify'), expect.anything()); // pas sans confirmation
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: "Vérifier l'intégrité" }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/backup-monitor/a/verify', expect.objectContaining({ method: 'POST', json: { store: 'main', backupType: 'ct', backupId: '102' } })));
  });
  it('historique : filtre « Échecs uniquement » et visionneuse d\'erreur', async () => {
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByRole('tab', { name: /Historique/ }));
    expect(screen.getAllByRole('row')).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Échecs uniquement' }));
    expect(screen.getAllByRole('row')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Détails' }));
    expect(screen.getByTestId('backup-log')).toHaveTextContent('no space left on device');
    fireEvent.click(screen.getByRole('button', { name: 'Charger le journal complet' }));
    expect(await screen.findByText('TASK ERROR: boom')).toBeInTheDocument();
  });
  it('datastores : GC avec confirmation', async () => {
    render(<Workspace initialInstanceId="a" />);
    fireEvent.click(await screen.findByRole('tab', { name: /Datastores/ }));
    expect(screen.getByTestId('backup-datastore')).toHaveTextContent('14.2x');
    fireEvent.click(screen.getByRole('button', { name: 'Lancer GC' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lancer GC' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/modules/backup-monitor/a/gc', expect.objectContaining({ json: { store: 'main' } })));
  });
  it('webhook-push : onglet Intégration (URL, jeton masqué), pas de datastores', async () => {
    provider = 'webhook-push';
    render(<Workspace initialInstanceId="a" />);
    expect(screen.queryByRole('tab', { name: /Datastores/ })).toBeNull();
    fireEvent.click(await screen.findByRole('tab', { name: /Intégration/ }));
    expect(screen.getByTestId('backup-ingest-url')).toHaveTextContent('/api/modules/backup-monitor/ingest/a');
    expect(screen.getByTestId('backup-integration')).toHaveTextContent('********');
  });
  it('exemples d\'intégration : placeholder de jeton, jamais de secret', () => {
    const ex = examples('https://os/api/modules/backup-monitor/ingest/a');
    for (const v of Object.values(ex)) { expect(v).toContain('<TOKEN>'); expect(v).toContain('/ingest/a'); }
  });
});

describe('Settings', () => {
  it('champs conditionnels : webhook-push masque l\'URL, génère un jeton affiché une fois', async () => {
    render(<Settings moduleId="backup-monitor" onClose={() => undefined} />);
    expect(screen.getByLabelText(/URL de l'API/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Type de source'), { target: { value: 'webhook-push' } });
    expect(screen.queryByLabelText(/URL de l'API/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Générer un jeton' }));
    expect(screen.getByTestId('backup-new-token').textContent).toMatch(/^[0-9a-f]{64}$/);
  });
  it('le test de connexion n\'envoie pas de secret vide ni masqué', async () => {
    render(<Settings moduleId="backup-monitor" instance={{ id: 'a', name: 'PBS', config: { providerType: 'pbs', baseUrl: 'https://pbs:8007', apiTokenId: 'a@b!c', apiTokenSecret: '********' } } as never} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: 'Tester la connexion' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalled());
    const body = apiFetch.mock.calls.find((c) => String(c[0]).endsWith('/test-connection'))![1].json;
    expect(body.apiTokenSecret).toBeUndefined();
    expect(await screen.findByText(/Connexion réussie/)).toBeInTheDocument();
  });
});
