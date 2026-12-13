import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import { csvCell, toCsv, type Snapshot } from './useSqlServer';

const bk = (ageHours: number) => ({ at: '2026-03-01T00:00:00Z', ageHours, sizeMb: 10 });
const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  ts: '2026-03-01T12:00:00Z', status: 'ok', version: 'Microsoft SQL Server 2019', edition: 'Developer Edition (64-bit)', productVersion: '15.0.4153.1', engineEdition: 3, uptimeSec: 90000,
  cpu: { sqlPct: 12, otherPct: 8 }, memory: { targetMb: 8192, committedMb: 6144, bufferPoolMb: 2048, pct: 75 }, ple: 4200, batchPerSec: 60.5, connections: 25, sessions: { total: 30, active: 4 },
  blocking: { count: 1, maxWaitMs: 15000, heads: [{ spid: 60, blockedBy: null, waitType: null, waitMs: 0, resource: null, db: 'app', login: 'alice', host: 'h1', app: null, status: 'sleeping', openTran: 1, command: null, sql: "UPDATE u SET x = '?'", blockedCount: 1, maxWaitMs: 15000, children: [{ spid: 61, blockedBy: 60, waitType: 'LCK_M_X', waitMs: 15000, resource: null, db: 'app', login: 'bob', host: 'h2', app: null, status: 'suspended', openTran: 0, command: null, sql: 'SELECT 1', blockedCount: 0, maxWaitMs: 0, children: [] }] }] },
  databases: [
    { id: 5, name: 'app', state: 'ONLINE', recovery: 'FULL', compat: 150, readOnly: false, system: false, dataMb: 1000, logMb: 200, dataUsedMb: 800, logUsedMb: 20, dataUsedPct: 80, logUsedPct: 10, files: [], backup: { full: bk(2), diff: null, log: bk(0.5) }, fullOverdue: false, fullLagHours: null },
    { id: 6, name: 'old', state: 'ONLINE', recovery: 'SIMPLE', compat: 140, readOnly: false, system: false, dataMb: 50, logMb: 10, dataUsedMb: 10, logUsedMb: 1, dataUsedPct: 20, logUsedPct: 10, files: [], backup: { full: null, diff: null, log: null }, fullOverdue: true, fullLagHours: null },
    { id: 1, name: 'master', state: 'ONLINE', recovery: 'SIMPLE', compat: 150, readOnly: false, system: true, dataMb: 8, logMb: 2, dataUsedMb: 5, logUsedMb: 1, dataUsedPct: 60, logUsedPct: 50, files: [], backup: { full: bk(3), diff: null, log: null }, fullOverdue: false, fullLagHours: null },
  ],
  agent: { available: true, reason: null, state: 'Running', failed: 1, jobs: [] }, backupThresholdHours: 24,
  alerts: [{ kind: 'backup-overdue', id: 'old', severity: 'warning', db: 'old', ageHours: null }, { kind: 'blocking', id: '60', severity: 'warning', headSpid: 60, blocked: 1 }], unavailable: [], ...over,
});
const apiFetch = vi.fn();
let readOnlyMode = true;
let agentOverride: Snapshot['agent'] | undefined;

vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useModuleEvents: () => undefined,
  useAuthRole: () => true,
  InstancePicker: () => null,
  useInstances: () => ({ data: [{ id: 'a', name: 'SQL-Lab', enabled: true, status: 'ok', config: {} }] }),
}));

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:sqlserver-manager', fr, true, true);
  i18n.addResourceBundle('en', 'mod:sqlserver-manager', en, true, true);
  await i18n.changeLanguage('fr');
});

beforeEach(() => {
  apiFetch.mockReset();
  readOnlyMode = true; agentOverride = undefined;
  apiFetch.mockImplementation(async (url: string, opts?: { method?: string; json?: unknown }) => {
    if (url.endsWith('/latest')) return { snapshot: snap(agentOverride !== undefined ? { agent: agentOverride } : {}), readOnlyMode };
    if (url.includes('/history')) return { samples: [{ ts: 't1', ple: 4000, batchPerSec: 50, cpuSql: 10, blocked: 0 }, { ts: 't2', ple: 4200, batchPerSec: 60, cpuSql: 12, blocked: 1 }] };
    if (url.includes('/fragmentation')) return { indexes: [{ schema: 'dbo', table: 'Clients', index: 'IX_low', type: 'NONCLUSTERED', fragPct: 5.5, pages: 200 }, { schema: 'dbo', table: 'Clients', index: 'IX_mid', type: 'NONCLUSTERED', fragPct: 20, pages: 300 }, { schema: 'dbo', table: 'Orders', index: 'IX_high', type: 'CLUSTERED', fragPct: 45, pages: 900 }] };
    if (url.includes('/missing-indexes')) return { indexes: [{ schema: 'dbo', table: 'Orders', equalityColumns: '[a]', inequalityColumns: null, includedColumns: '[b]', seeks: 10, scans: 2, impactPct: 80, improvement: 1000 }] };
    if (url.endsWith('/indexes/maintenance')) return { ok: true, ms: 12 };
    if (url.endsWith('/sessions')) return { sessions: [{ spid: 77, login: 'bob', host: 'h', app: 'App', db: 'app', status: 'running', cpuMs: 1500, reads: 1234, writes: 1, openTran: 0, blockedBy: 0, waitType: null, elapsedMs: 10, command: 'SELECT', sqlText: 'SELECT * FROM big_table' }] };
    if (url.endsWith('/blocking')) return snap().blocking;
    if (url.endsWith('/sessions/kill')) return { ok: true, spid: 77 };
    if (url.endsWith('/jobs')) return { jobs: [{ jobId: 'aaaa', name: 'Backup nightly', enabled: true, status: 'succeeded', lastRun: '2026-03-01T02:00:00Z', durationSec: 95, message: null }, { jobId: 'bbbb', name: 'Index maint', enabled: true, status: 'failed', lastRun: '2026-03-01T03:00:00Z', durationSec: 3, message: 'Échec de l\'étape' }] };
    if (url.endsWith('/jobs/start')) return { ok: true, job: 'Backup nightly' };
    if (url.includes('/history') && url.includes('/jobs/')) return { history: [] };
    if (url.endsWith('/query')) return { columns: ['name', 'n'], rows: [{ name: 'a,b', n: 1 }, { name: '=SUM(A1)', n: 2 }], truncated: false, ms: 7 };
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
  it('toutes les clés utilisées par l\'UI existent (hors clés dynamiques)', () => {
    const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v as object, `${p}${k}.`) : [`${p}${k}`]));
    const have = new Set(keys(fr));
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : /\.tsx?$/.test(f) && !f.includes('.test.') ? [join(d, f)] : []));
    const used = new Set<string>();
    for (const file of walk(__dirname)) for (const m of readFileSync(file, 'utf8').matchAll(/\bt\('([a-zA-Z][\w.-]*)'/g)) used.add(m[1]);
    expect([...used].filter((k) => !have.has(k))).toEqual([]);
  });
});

describe('export CSV', () => {
  it('échappe guillemets/virgules et neutralise l\'injection de formules', () => {
    expect(csvCell('a,b')).toBe('"a,b"'); expect(csvCell('x"y')).toBe('"x""y"'); expect(csvCell(null)).toBe('');
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)"); expect(csvCell('@cmd')).toBe("'@cmd"); expect(csvCell('-1+1')).toBe("'-1+1"); expect(csvCell(5)).toBe('5');
    expect(toCsv(['a', 'b'], [{ a: 1, b: '=1' }])).toBe("a,b\r\n1,'=1");
  });
});

describe('Widget', () => {
  it('instance unique : PLE, batch/s, sessions bloquées en direct, badge d\'alerte et lecture seule', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    expect(await screen.findByTestId('mssql-ple')).toHaveTextContent(/4[\s,.\u202f\u00a0]?200/);
    expect(screen.getByTestId('mssql-batch')).toHaveTextContent('60.5');
    expect(screen.getByTestId('mssql-blocked')).toHaveTextContent('1 session(s) bloquée(s)');
    expect(screen.getByTestId('mssql-badge')).toHaveTextContent('1 sauvegarde(s) en retard');
    expect(screen.getByTestId('mssql-badge')).toHaveTextContent('1 job(s) Agent en échec');
    expect(screen.getByTestId('mssql-readonly')).toHaveTextContent('LECTURE SEULE');
    expect(screen.getByRole('meter', { name: 'Mémoire SQL Server' })).toHaveAttribute('aria-valuenow', '75');
  });
  it('pas de badge de lecture seule en mode lecture-écriture', async () => {
    readOnlyMode = false;
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    await screen.findByTestId('mssql-ple');
    expect(screen.queryByTestId('mssql-readonly')).toBeNull();
  });
  it('mode agrégé : une ligne par instance', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget mode="aggregate" />);
    expect(await screen.findByTestId('mssql-row')).toHaveTextContent('SQL-Lab');
  });
});

describe('Workspace', () => {
  it('en-tête (édition, mode READ-ONLY, sessions actives) et vue d\'ensemble avec alertes', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    expect(await screen.findByTestId('mssql-overview')).toBeInTheDocument();
    expect(screen.getByTestId('mssql-edition')).toHaveTextContent('Developer Edition (64-bit) · 15.0.4153.1');
    expect(screen.getByTestId('mssql-mode')).toHaveTextContent('READ-ONLY');
    expect(screen.getByTestId('mssql-sessions')).toHaveTextContent('4 session(s) active(s)');
    expect(screen.getByTestId('mssql-alerts')).toHaveTextContent('Sauvegarde Full en retard sur old (dernière : jamais)');
    expect(screen.getByTestId('mssql-alerts')).toHaveTextContent('la session 60 bloque 1 session(s)');
  });

  it('bases : occupation Data/Log et badges de fraîcheur Full / Diff / Log', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: /Bases de données/ }));
    const rows = await screen.findAllByTestId('mssql-db-row');
    expect(rows).toHaveLength(3);
    const app = rows[0];
    expect(within(app).getByRole('meter', { name: 'app Données (.mdf/.ndf)' })).toHaveAttribute('aria-valuenow', '80');
    expect(within(app).getByTestId('mssql-bk-full')).toHaveClass('text-hud-ok');
    expect(within(app).getByTestId('mssql-bk-log')).toHaveTextContent('Log 30 min');
    const old = rows[1];
    expect(within(old).getByTestId('mssql-bk-full')).toHaveClass('text-hud-danger');
    expect(within(old).getByTestId('mssql-bk-full')).toHaveTextContent('jamais');
  });

  it('index : seuils de couleur 10 % / 30 %, actions désactivées en lecture seule, onglet index manquants', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: /Index & optimisation/ }));
    fireEvent.click(await screen.findByTestId('mssql-analyze'));
    const pcts = await screen.findAllByTestId('mssql-frag-pct');
    expect(pcts[0]).toHaveClass('text-hud-ok'); expect(pcts[1]).toHaveClass('text-hud-warn'); expect(pcts[2]).toHaveClass('text-hud-danger');
    for (const b of [...screen.getAllByTestId('mssql-reorg'), ...screen.getAllByTestId('mssql-rebuild')]) expect(b).toBeDisabled();
    expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('/databases/app/fragmentation?minPct=10'));
    fireEvent.click(screen.getByRole('tab', { name: 'Index manquants' }));
    fireEvent.click(screen.getByTestId('mssql-analyze'));
    expect(await screen.findByTestId('mssql-missing-row')).toHaveTextContent('dbo.Orders');
  });

  it('index : Rebuild en deux temps en lecture-écriture, charge utile exacte', async () => {
    readOnlyMode = false;
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    await waitFor(() => expect(screen.getByTestId('mssql-mode')).toHaveTextContent('READ-WRITE'));
    fireEvent.click(screen.getByRole('tab', { name: /Index & optimisation/ }));
    fireEvent.click(await screen.findByTestId('mssql-analyze'));
    const rebuild = (await screen.findAllByTestId('mssql-rebuild'))[2];
    await waitFor(() => expect(rebuild).not.toBeDisabled());
    fireEvent.click(rebuild);
    expect(rebuild).toHaveTextContent('Confirmer');
    expect(apiFetch).not.toHaveBeenCalledWith(expect.stringContaining('/indexes/maintenance'), expect.anything());
    fireEvent.click(rebuild);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('/databases/app/indexes/maintenance'), expect.objectContaining({ json: { schema: 'dbo', table: 'Orders', index: 'IX_high', action: 'rebuild' } })));
  });

  it('activité : arbre de blocage (Head Blocker), aperçu T-SQL, KILL désactivé en lecture seule', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: /Activité & blocages/ }));
    const head = await screen.findByTestId('mssql-head-blocker');
    expect(head).toHaveTextContent('Head Blocker'); expect(head).toHaveTextContent('SPID 60');
    expect(within(head).getByTestId('mssql-blocked-session')).toHaveTextContent('LCK_M_X');
    const kill = await screen.findByTestId('mssql-kill');
    expect(kill).toBeDisabled();
    fireEvent.click(screen.getByTestId('mssql-sql-toggle'));
    expect(screen.getByTestId('mssql-sql')).toHaveTextContent('SELECT * FROM big_table');
  });

  it('activité : KILL exige de saisir le SPID en lecture-écriture', async () => {
    readOnlyMode = false;
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    await waitFor(() => expect(screen.getByTestId('mssql-mode')).toHaveTextContent('READ-WRITE'));
    fireEvent.click(screen.getByRole('tab', { name: /Activité & blocages/ }));
    const kill = await screen.findByTestId('mssql-kill');
    await waitFor(() => expect(kill).not.toBeDisabled());
    fireEvent.click(kill);
    const confirm = await screen.findByTestId('mssql-kill-confirm');
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByTestId('mssql-kill-input'), { target: { value: '78' } });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByTestId('mssql-kill-input'), { target: { value: '77' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('/sessions/kill'), expect.objectContaining({ json: { spid: 77, confirm: 77 } })));
  });

  it('jobs : statuts, démarrage désactivé en lecture seule ; Express sans Agent', async () => {
    const { default: Workspace } = await import('./Workspace');
    const { unmount } = render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: /Jobs SQL Agent/ }));
    const statuses = await screen.findAllByTestId('mssql-job-status');
    expect(statuses[0]).toHaveTextContent('Réussi'); expect(statuses[1]).toHaveTextContent('Échec');
    for (const b of screen.getAllByTestId('mssql-job-start')) expect(b).toBeDisabled();
    unmount();

    agentOverride = { available: false, reason: 'express', state: null, jobs: [], failed: 0 };
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: /Jobs SQL Agent/ }));
    expect(await screen.findByTestId('mssql-agent-unavailable')).toHaveTextContent('Express');
  });

  it('jobs : démarrage en deux temps en lecture-écriture', async () => {
    readOnlyMode = false;
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    await waitFor(() => expect(screen.getByTestId('mssql-mode')).toHaveTextContent('READ-WRITE'));
    fireEvent.click(screen.getByRole('tab', { name: /Jobs SQL Agent/ }));
    const start = (await screen.findAllByTestId('mssql-job-start'))[0];
    await waitFor(() => expect(start).not.toBeDisabled());
    fireEvent.click(start); expect(start).toHaveTextContent('Confirmer');
    fireEvent.click(start);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('/jobs/start'), expect.objectContaining({ json: { jobId: 'aaaa' } })));
  });

  it('console : exécution, grille, export CSV/JSON', async () => {
    const created: Blob[] = [];
    const URLany = URL as unknown as { createObjectURL: (b: Blob) => string; revokeObjectURL: (u: string) => void };
    URLany.createObjectURL = (b: Blob) => { created.push(b); return 'blob:x'; }; URLany.revokeObjectURL = () => undefined;
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: /Console T-SQL/ }));
    fireEvent.change(await screen.findByTestId('mssql-sql-input'), { target: { value: 'SELECT name, n FROM t' } });
    fireEvent.click(screen.getByTestId('mssql-run'));
    const grid = await screen.findByTestId('mssql-grid');
    expect(grid).toHaveTextContent('a,b');
    expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('/query'), expect.objectContaining({ json: { sql: 'SELECT name, n FROM t', database: 'app' } }));
    fireEvent.click(screen.getByTestId('mssql-export-csv'));
    expect(created).toHaveLength(1);
    expect(await created[0].text()).toBe("name,n\r\n\"a,b\",1\r\n'=SUM(A1),2");
    fireEvent.click(screen.getByTestId('mssql-export-json'));
    expect(JSON.parse(await created[1].text())[0]).toEqual({ name: 'a,b', n: 1 });
    click.mockRestore();
  });
});

describe('Settings', () => {
  const inst = { id: 'a', moduleId: 'sqlserver-manager', name: 'SQL-Lab', enabled: true, config: { host: 'sql1.lab', port: 1433, username: 'ologicos_monitor', password: '********', readOnlyMode: true }, status: 'ok' as const, lastSeenAt: null, tags: [], createdAt: '', updatedAt: '' };
  it('mot de passe jamais pré-rempli, test de connexion (version + édition), enregistrement sans mot de passe vide', async () => {
    apiFetch.mockImplementation(async (url: string) => (url.endsWith('/test-connection') ? { ok: true, version: 'Microsoft SQL Server 2022', edition: 'Express Edition (64-bit)', productVersion: '16.0.1000.6', ms: 3 } : { ok: true }));
    const { default: Settings } = await import('./Settings');
    const onClose = vi.fn();
    render(<Settings moduleId="sqlserver-manager" instance={inst} onClose={onClose} />);
    const pw = screen.getByPlaceholderText('Laisser vide pour conserver le mot de passe enregistré') as HTMLInputElement;
    expect(pw.value).toBe('');
    fireEvent.click(screen.getByTestId('mssql-test'));
    expect(await screen.findByTestId('mssql-test-result')).toHaveTextContent('Express Edition (64-bit)');
    expect(apiFetch.mock.calls.find((c) => String(c[0]).endsWith('/test-connection'))?.[1].json).not.toHaveProperty('password');
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const patch = apiFetch.mock.calls.find((c) => String(c[1]?.method) === 'PATCH');
    expect(patch?.[1].json.config).not.toHaveProperty('password');
    expect(patch?.[1].json.config).toMatchObject({ host: 'sql1.lab', port: 1433, readOnlyMode: true, encrypt: true, trustServerCertificate: true });
  });
  it('création : mot de passe, hôte et compte obligatoires ; échec de test traduit', async () => {
    const { default: Settings } = await import('./Settings');
    render(<Settings moduleId="sqlserver-manager" instance={null} onClose={() => undefined} />);
    expect(screen.getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
    expect(screen.getByTestId('mssql-test')).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Hôte/), { target: { value: 'bad host;' } });
    expect(screen.getAllByText('Valeur invalide.').length).toBeGreaterThan(0);
  });
  it('lecture-écriture : avertissement de moindre privilège', async () => {
    const { default: Settings } = await import('./Settings');
    render(<Settings moduleId="sqlserver-manager" instance={inst} onClose={() => undefined} />);
    fireEvent.click(screen.getByLabelText(/Mode lecture seule/));
    expect(screen.getByText(/moindre privilège/)).toBeInTheDocument();
  });
});
