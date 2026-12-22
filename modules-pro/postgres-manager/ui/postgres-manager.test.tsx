import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import { csvCell, toCsv, type Snapshot } from './usePostgres';
import { highlight, formatSql } from './sqlHighlight';
import { matches } from './tabs/Activity';

const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  ts: '2026-03-01T12:00:00Z', status: 'degraded', version: 'PostgreSQL 16.3', major: 16, versionNum: 160003, database: 'postgres', uptimeSec: 90000, role: 'primary',
  connections: { total: 40, active: 5, idle: 30, idleInTx: 3, waiting: 1, longRunning: 2, idleInTxLong: 1, max: 100, usedPct: 40 },
  blocking: { count: 1, maxWaitMs: 15000, heads: [{ pid: 100, blockedBy: null, blockedByAll: [], waitType: null, lockWanted: null, waitMs: 0, xactMs: 5000, db: 'app', user: 'alice', host: null, app: null, state: 'idle in transaction', sql: "UPDATE u SET x = '?'", blockedCount: 1, maxWaitMs: 15000,
    children: [{ pid: 101, blockedBy: 100, blockedByAll: [100], waitType: 'Lock', lockWanted: 'transactionid:ShareLock', waitMs: 15000, xactMs: null, db: 'app', user: 'bob', host: null, app: null, state: 'active', sql: 'SELECT 1', blockedCount: 0, maxWaitMs: 0, children: [] }] }] },
  databases: [
    { name: 'app', sizeBytes: 5_000_000, connections: 20, commits: 1000, rollbacks: 10, deadlocks: 1, tempFiles: 2, tempBytes: 2048, cacheHitPct: 99, cacheHitRecentPct: null, extensions: [{ name: 'pgvector', version: '0.7' }] },
    { name: 'postgres', sizeBytes: 8_000_000, connections: 1, commits: 50, rollbacks: 0, deadlocks: 0, tempFiles: 0, tempBytes: 0, cacheHitPct: 85, cacheHitRecentPct: null, extensions: null },
  ],
  totals: { sizeBytes: 13_000_000, cacheHitPct: 97.5, txPerSec: 12.5 }, replication: { role: 'primary', replicas: [] },
  maintenance: { at: '2026-03-01T11:55:00Z', topDead: [{ database: 'app', schema: 'public', table: 'events', live: 800, dead: 200, bloatPct: 20, totalBytes: 9000, tableBytes: 4000, lastVacuum: null, lastAutovacuum: null, lastAnalyze: null, lastAutoanalyze: null }], topSize: [], unusedIndexes: [{ database: 'app', schema: 'public', table: 'events', index: 'ix_old', bytes: 4096 }] },
  alerts: [{ kind: 'locks-blocking', id: '100', severity: 'warning', blockingPid: 100, blocked: 1 }], unavailable: [], ...over,
});
const apiFetch = vi.fn();
let allowWrite = false;
let snapOver: Partial<Snapshot> = {};

vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  useModuleEvents: () => undefined,
  useAuthRole: () => true,
  InstancePicker: () => null,
  useInstances: () => ({ data: [{ id: 'a', name: 'PG-Lab', enabled: true, status: 'ok', config: {} }] }),
}));

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:postgres-manager', fr, true, true);
  i18n.addResourceBundle('en', 'mod:postgres-manager', en, true, true);
  await i18n.changeLanguage('fr');
});

beforeEach(() => {
  apiFetch.mockReset();
  allowWrite = false; snapOver = {};
  apiFetch.mockImplementation(async (url: string) => {
    if (url.endsWith('/latest')) return { snapshot: snap(snapOver), allowWriteQueries: allowWrite };
    if (url.includes('/history')) return { samples: [{ ts: 't1', connections: 30, txPerSec: 10, blocked: 0 }, { ts: 't2', connections: 40, txPerSec: 12, blocked: 1 }] };
    if (url.endsWith('/sessions')) return { sessions: [
      { pid: 77, user: 'bob', db: 'app', app: 'psql', host: null, state: 'active', waitType: null, waitEvent: null, queryMs: 9000, stateMs: 9000, xactMs: 9000, blockedBy: [], restricted: false, sql: 'select * from big_table where a = 1 order by b' },
      { pid: 78, user: 'eve', db: 'app', app: 'web', host: null, state: 'active', waitType: 'Lock', waitEvent: 'transactionid', queryMs: 100, stateMs: 100, xactMs: 100, blockedBy: [77], restricted: false, sql: 'update t set a = 1' },
      { pid: 79, user: 'idle', db: 'app', app: 'web', host: null, state: 'idle', waitType: null, waitEvent: null, queryMs: 1, stateMs: 5000, xactMs: null, blockedBy: [], restricted: false, sql: 'select 1' },
    ] };
    if (url.endsWith('/blocking')) return snap().blocking;
    if (url.endsWith('/sessions/cancel') || url.endsWith('/sessions/terminate')) return { pid: 77, ok: true };
    if (url.endsWith('/maintenance/vacuum')) return { ok: true, ms: 5 };
    if (url.endsWith('/maintenance')) return { topDead: [], topSize: [], unusedIndexes: [] };
    if (url.endsWith('/schemas')) return { schemas: ['public'] };
    if (url.endsWith('/schemas/public')) return { relations: [{ name: 'orders', kind: 'table', estRows: 1200, totalBytes: 32768, tableBytes: 16384, indexBytes: 16384 }], indexes: [], functions: [] };
    if (url.endsWith('/tables/orders')) return { schema: 'public', name: 'orders', kind: 'r', totalBytes: 32768, tableBytes: 16384, indexBytes: 16384, estRows: 1200, columns: [{ pos: 1, name: 'id', type: 'integer', nullable: false, default: null, primary: true }, { pos: 2, name: 'user_id', type: 'integer', nullable: true, default: null, primary: false }], constraints: [{ name: 'orders_pkey', type: 'primary', def: 'PRIMARY KEY (id)' }, { name: 'fk', type: 'foreign', def: 'FOREIGN KEY (user_id) REFERENCES users(id)' }], indexes: [] };
    if (url.includes('/preview')) return { columns: ['id'], rows: [{ id: 1 }], truncated: false, ms: 3, page: 0, pageSize: 100 };
    if (url.endsWith('/query')) return { columns: ['name', 'n'], rows: [{ name: 'a,b', n: 1 }, { name: '=SUM(A1)', n: 2 }], truncated: false, ms: 7 };
    return { ok: true };
  });
});

describe('locales', () => {
  const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v as object, `${p}${k}.`) : [`${p}${k}`]));
  it('FR et EN ont exactement les mêmes clés', () => expect(keys(fr).sort()).toEqual(keys(en).sort()));
  it('aucune couleur hexadécimale en dur dans l\'UI du module', () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : /\.tsx?$/.test(f) && !f.includes('.test.') ? [join(d, f)] : []));
    for (const file of walk(__dirname)) expect(readFileSync(file, 'utf8'), file).not.toMatch(/#[0-9a-fA-F]{3,8}\b(?!\w)/);
  });
  it('toutes les clés statiques utilisées par l\'UI existent', () => {
    const have = new Set(keys(fr));
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : /\.tsx?$/.test(f) && !f.includes('.test.') ? [join(d, f)] : []));
    const used = new Set<string>();
    for (const file of walk(__dirname)) for (const m of readFileSync(file, 'utf8').matchAll(/\bt\('([a-zA-Z][\w.-]*)'/g)) used.add(m[1]);
    expect([...used].filter((k) => !have.has(k))).toEqual([]);
  });
});

describe('utilitaires', () => {
  it('CSV : échappe guillemets/virgules et neutralise l\'injection de formules', () => {
    expect(csvCell('a,b')).toBe('"a,b"'); expect(csvCell('x"y')).toBe('"x""y"'); expect(csvCell(null)).toBe('');
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)"); expect(csvCell('@cmd')).toBe("'@cmd"); expect(csvCell('-1+1')).toBe("'-1+1");
    expect(toCsv(['a', 'b'], [{ a: 1, b: '=1' }])).toBe("a,b\r\n1,'=1");
  });
  it('coloration : la concaténation des segments redonne exactement le texte', () => {
    for (const sql of ["SELECT 'a''b', \"Col\" FROM t -- fin\nWHERE x > 10.5 /* c /* d */ */ AND y = $$z;$$", 'select $tag$ x $tag$, $1', "SELECT '", '', '€ ≠ é']) {
      expect(highlight(sql).map((s) => s.text).join('')).toBe(sql);
    }
    const segs = highlight("SELECT 'x' FROM t");
    expect(segs.find((s) => s.text === 'SELECT')?.kind).toBe('keyword'); expect(segs.find((s) => s.text === "'x'")?.kind).toBe('string');
    expect(highlight("select 'from where'").filter((s) => s.kind === 'keyword').map((s) => s.text)).toEqual(['select']);
  });
  it('mise en forme : un saut de ligne avant les clauses, sans toucher aux littéraux', () => {
    expect(formatSql("select a from t where b = 'x from y' order by a")).toBe("select a\nfrom t\nwhere b = 'x from y'\norder by a");
  });
  it('filtres de sessions', () => {
    const s = (over: object) => ({ pid: 1, state: 'active', queryMs: 100, blockedBy: [], ...over }) as unknown as Parameters<typeof matches>[0];
    expect(matches(s({}), 'active')).toBe(true); expect(matches(s({ state: 'idle' }), 'active')).toBe(false);
    expect(matches(s({ queryMs: 6000 }), 'long')).toBe(true); expect(matches(s({ queryMs: 5000 }), 'long')).toBe(false);
    expect(matches(s({ blockedBy: [2] }), 'blocked')).toBe(true); expect(matches(s({ state: 'idle' }), 'all')).toBe(true);
  });
});

describe('Widget', () => {
  it('instance unique : statut, version majeure, connexions actives/max, cache hit, taille, badge de verrous et requêtes longues', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    expect(await screen.findByTestId('pg-widget-cache')).toHaveTextContent('97.5 %');
    expect(screen.getByTestId('pg-widget-version')).toHaveTextContent('En ligne');
    expect(screen.getByTestId('pg-widget-version')).toHaveTextContent('PostgreSQL 16');
    expect(screen.getByRole('meter', { name: 'Connexions (actives / max)' })).toHaveAttribute('aria-valuenow', '40');
    expect(screen.getByText('5 / 100')).toBeInTheDocument();
    expect(screen.getByTestId('pg-widget-size')).toHaveTextContent(/12[.,]4 Mio/);
    expect(screen.getByTestId('pg-badge')).toHaveTextContent('1 verrou(s) bloquant(s)');
    expect(screen.getByTestId('pg-badge')).toHaveTextContent('2 requête(s) > 5 s');
  });
  it('sans verrou ni requête longue : aucun badge ; instance injoignable : hors ligne', async () => {
    snapOver = { status: 'down', blocking: { count: 0, maxWaitMs: 0, heads: [] }, connections: { ...snap().connections!, longRunning: 0 } };
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    await screen.findByTestId('pg-widget-cache');
    expect(screen.queryByTestId('pg-badge')).toBeNull();
    expect(screen.getByTestId('pg-widget-version')).toHaveTextContent('Hors ligne');
  });
});

describe('Workspace', () => {
  it('en-tête (version, rôle, uptime, cache, connexions, mode lecture seule) et vue d\'ensemble', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    expect(await screen.findByTestId('pg-overview')).toBeInTheDocument();
    expect(screen.getByTestId('pg-version')).toHaveTextContent('PostgreSQL 16.3 · Primaire');
    expect(screen.getByTestId('pg-cache')).toHaveTextContent('97.5 %');
    expect(screen.getByTestId('pg-conn')).toHaveTextContent('40 / 100');
    expect(screen.getByTestId('pg-header-mode')).toHaveTextContent('MODE LECTURE SEULE');
    expect(screen.getByTestId('pg-alerts')).toHaveTextContent('PID 100 bloque 1 session(s)');
    const rows = screen.getAllByTestId('pg-database-row');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('pgvector');
    expect(rows[1]).toHaveTextContent('collecte en cours');
    expect(screen.getByTestId('pg-db-select')).toHaveValue('postgres');
  });
  it('mode écriture autorisée affiché dans l\'en-tête', async () => {
    allowWrite = true;
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    expect(await screen.findByTestId('pg-header-mode')).toHaveTextContent('ÉCRITURE AUTORISÉE');
  });
  it('activité : filtres, arbre de blocage, SQL formaté', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: /Activité/ }));
    expect(await screen.findByTestId('pg-head-blocker')).toHaveTextContent('PID 100');
    expect(screen.getByTestId('pg-blocked-session')).toHaveTextContent('transactionid:ShareLock');
    await waitFor(() => expect(screen.getAllByTestId('pg-session-row')).toHaveLength(2));
    fireEvent.click(screen.getByTestId('pg-filter-long'));
    expect(screen.getAllByTestId('pg-session-row')).toHaveLength(1);
    fireEvent.click(screen.getByTestId('pg-filter-blocked'));
    expect(screen.getAllByTestId('pg-session-row')[0]).toHaveTextContent('78');
    fireEvent.click(screen.getByTestId('pg-filter-all'));
    expect(screen.getAllByTestId('pg-session-row')).toHaveLength(3);
    fireEvent.click(screen.getAllByTestId('pg-sql-toggle')[0]);
    expect(screen.getByTestId('pg-sql').textContent).toContain('\nfrom big_table');
  });
  it('activité : terminer exige de ressaisir le PID, envoie la confirmation, puis recharge', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: /Activité/ }));
    await waitFor(() => expect(screen.getAllByTestId('pg-session-row').length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByTestId('pg-terminate')[0]);
    const ok = screen.getByTestId('pg-confirm');
    expect(ok).toBeDisabled();
    fireEvent.change(screen.getByTestId('pg-confirm-input'), { target: { value: '12' } });
    expect(ok).toBeDisabled();
    fireEvent.change(screen.getByTestId('pg-confirm-input'), { target: { value: '77' } });
    fireEvent.click(ok);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('/sessions/terminate'), expect.objectContaining({ method: 'POST', json: { pid: 77, confirm: 77 } })));
  });
  it('activité : annuler la requête n\'est proposé que sur une session active', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: /Activité/ }));
    fireEvent.click(await screen.findByTestId('pg-filter-all'));
    await waitFor(() => expect(screen.getAllByTestId('pg-cancel')).toHaveLength(3));
    expect(screen.getAllByTestId('pg-cancel')[2]).toBeDisabled();
    expect(screen.getAllByTestId('pg-cancel')[0]).toBeEnabled();
  });
  it('explorateur : arborescence, colonnes avec PK/FK, aperçu, SELECT inséré', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: /Explorateur/ }));
    fireEvent.click(await screen.findByTestId('pg-schema'));
    fireEvent.click(await screen.findByTestId('pg-relation'));
    const cols = await screen.findByTestId('pg-columns');
    expect(cols).toHaveTextContent('user_id'); expect(cols).toHaveTextContent('PK'); expect(cols).toHaveTextContent('FK');
    fireEvent.click(screen.getByTestId('pg-preview'));
    expect(await screen.findByTestId('pg-result')).toHaveTextContent('1 ligne(s)');
    fireEvent.click(screen.getByTestId('pg-insert-select'));
    expect((screen.getByTestId('pg-editor') as HTMLTextAreaElement).value).toBe('SELECT * FROM "public"."orders" LIMIT 100;');
  });
  it('console : badge lecture seule, exécution, export CSV (formules neutralisées) et JSON', async () => {
    const created: Blob[] = [];
    const URLany = URL as unknown as { createObjectURL: (b: Blob) => string; revokeObjectURL: (u: string) => void };
    URLany.createObjectURL = (b: Blob) => { created.push(b); return 'blob:x'; }; URLany.revokeObjectURL = () => undefined;
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: /Explorateur/ }));
    expect(await screen.findByTestId('pg-mode')).toHaveTextContent('MODE LECTURE SEULE');
    fireEvent.change(screen.getByTestId('pg-editor'), { target: { value: 'SELECT name, n FROM t' } });
    fireEvent.click(screen.getByTestId('pg-run'));
    expect(await screen.findByTestId('pg-result')).toHaveTextContent('a,b');
    expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('/query'), expect.objectContaining({ json: { sql: 'SELECT name, n FROM t', database: 'postgres' } }));
    fireEvent.click(screen.getByTestId('pg-export-csv'));
    expect(await created[0].text()).toBe("name,n\r\n\"a,b\",1\r\n'=SUM(A1),2");
    fireEvent.click(screen.getByTestId('pg-export-json'));
    expect(JSON.parse(await created[1].text())[0]).toEqual({ name: 'a,b', n: 1 });
    click.mockRestore();
  });
  it('console : une erreur serveur est affichée sous forme de message traduit, jamais brute', async () => {
    const { ApiError } = await import('@ologicos/sdk');
    const base = apiFetch.getMockImplementation()!;
    apiFetch.mockImplementation(async (url: string, o?: unknown) => { if (url.endsWith('/query')) throw new ApiError(400, 'invalid_input'); return base(url, o); });
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: /Explorateur/ }));
    fireEvent.click(await screen.findByTestId('pg-run'));
    expect(await screen.findByTestId('pg-query-error')).toHaveTextContent('Entrée invalide');
  });
  it('maintenance : lignes mortes, VACUUM ANALYZE en deux temps avec la charge utile exacte, index inutilisés', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: /Maintenance/ }));
    expect(await screen.findByTestId('pg-top-dead')).toHaveTextContent('events');
    expect(screen.getByTestId('pg-unused')).toHaveTextContent('ix_old');
    fireEvent.click(screen.getByTestId('pg-vacuum'));
    expect(apiFetch).not.toHaveBeenCalledWith(expect.stringContaining('/maintenance/vacuum'), expect.anything());
    fireEvent.click(screen.getByTestId('pg-vacuum-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('/maintenance/vacuum'), expect.objectContaining({ json: { database: 'app', schema: 'public', table: 'events' } })));
  });
});

describe('Settings', () => {
  const inst = { id: 'a', moduleId: 'postgres-manager', name: 'PG-Lab', enabled: true, config: { host: 'pg1.lab', port: 5432, defaultDatabase: 'infra', username: 'ologicos_monitor', password: '********', sslMode: 'require', allowWriteQueries: false }, status: 'ok' as const, lastSeenAt: null, tags: [], createdAt: '', updatedAt: '' };
  it('mot de passe jamais pré-rempli ni renvoyé, test de connexion, enregistrement sans mot de passe vide', async () => {
    apiFetch.mockImplementation(async (url: string) => (url.endsWith('/test-connection') ? { ok: true, version: 'PostgreSQL 17.1', role: 'standby', databases: ['a', 'b'], uptimeSec: 5, ms: 3 } : { ok: true }));
    const { default: Settings } = await import('./Settings');
    const onClose = vi.fn();
    render(<Settings moduleId="postgres-manager" instance={inst} onClose={onClose} />);
    expect((screen.getByPlaceholderText('Laisser vide pour conserver le mot de passe enregistré') as HTMLInputElement).value).toBe('');
    fireEvent.click(screen.getByTestId('pg-test'));
    expect(await screen.findByTestId('pg-test-result')).toHaveTextContent('PostgreSQL 17.1 · Standby · 2 base(s)');
    expect(apiFetch.mock.calls.find((c) => String(c[0]).endsWith('/test-connection'))?.[1].json).not.toHaveProperty('password');
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const patch = apiFetch.mock.calls.find((c) => String(c[1]?.method) === 'PATCH');
    expect(patch?.[1].json.config).not.toHaveProperty('password');
    expect(patch?.[1].json.config).toMatchObject({ host: 'pg1.lab', port: 5432, defaultDatabase: 'infra', sslMode: 'require', allowWriteQueries: false });
  });
  it('création : champs obligatoires, hôte validé, test désactivé tant que le formulaire est invalide', async () => {
    const { default: Settings } = await import('./Settings');
    render(<Settings moduleId="postgres-manager" instance={null} onClose={() => undefined} />);
    expect(screen.getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
    expect(screen.getByTestId('pg-test')).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Hôte/), { target: { value: 'bad host;' } });
    expect(screen.getAllByText('Valeur invalide.').length).toBeGreaterThan(0);
  });
  it('écriture autorisée : avertissement affiché', async () => {
    const { default: Settings } = await import('./Settings');
    render(<Settings moduleId="postgres-manager" instance={inst} onClose={() => undefined} />);
    fireEvent.click(screen.getByLabelText(/Autoriser les requêtes d'écriture/));
    expect(screen.getByText(/seront possibles pour les administrateurs/)).toBeInTheDocument();
  });
});
