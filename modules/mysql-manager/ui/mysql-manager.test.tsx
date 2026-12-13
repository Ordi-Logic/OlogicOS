import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import { csvCell, toCsv, type Snapshot } from './useMysql';
import { highlight, formatSql } from './sqlHighlight';
import { matches } from './tabs/Processes';

const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  ts: '2026-03-01T12:00:00Z', status: 'degraded', flavor: 'mariadb', engineLabel: 'MariaDB', version: 'MariaDB 11.4.2', versionNumber: '11.4.2', major: 11, hostname: 'db1', readOnly: false, uptimeSec: 90000,
  connections: { connected: 40, max: 100, usedPct: 40, running: 5, abortedConnects: 2, abortedClients: 1, maxUsed: 60 },
  perf: { qps: 123.4, slowQueries: 7, slowPerSec: 0, questions: 1000, bytesInPerSec: 2048, bytesOutPerSec: 4096, bytesReceived: 1, bytesSent: 2 },
  innodb: { bufferPoolBytes: 134217728, pagesTotal: 8192, pagesFree: 100, hitPct: 99.2, hitRecentPct: 99.5 },
  processes: { total: 10, active: 3, longRunning: 2 },
  blocking: { count: 1, maxWaitMs: 15000, waitingOrphans: [], heads: [{ id: 100, blockedBy: null, blockedByAll: [], waitMs: 0, xactSec: 50, rowsLocked: 3, rowsModified: 1, user: 'alice', host: 'h1', db: 'app', state: 'RUNNING', sql: 'UPDATE t SET a = ?', blockedCount: 1, maxWaitMs: 15000,
    children: [{ id: 101, blockedBy: 100, blockedByAll: [100], waitMs: 15000, xactSec: 15, rowsLocked: 0, rowsModified: 0, user: 'bob', host: 'h2', db: 'app', state: 'LOCK WAIT', sql: 'UPDATE t SET a = 2', blockedCount: 0, maxWaitMs: 0, children: [] }] }] },
  databases: [
    { name: 'app', charset: 'utf8mb4', tables: 12, dataBytes: 5_000_000, indexBytes: 1_000_000, freeBytes: 2_000_000, sizeBytes: 6_000_000, fragPct: 25, engines: ['InnoDB'] },
    { name: 'wp', charset: 'latin1', tables: 3, dataBytes: 800_000, indexBytes: 100_000, freeBytes: 0, sizeBytes: 900_000, fragPct: 0, engines: ['Aria', 'InnoDB'] },
  ],
  totals: { sizeBytes: 6_900_000, dataBytes: 5_800_000, indexBytes: 1_100_000, freeBytes: 2_000_000, qps: 123.4, hitPct: 99.2 },
  maintenance: { at: '2026-03-01T11:55:00Z', topFragmented: [{ database: 'app', table: 'events', engine: 'InnoDB', rows: 1000, dataBytes: 4000, indexBytes: 1000, freeBytes: 5000, fragPct: 50 }], topSize: [] },
  replication: null, galera: { size: 3, state: 'Synced', ready: true, clusterStatus: 'Primary' },
  alerts: [{ kind: 'locks-blocking', id: '100', severity: 'warning', blockingThread: 100, blocked: 1 }], unavailable: [], ...over,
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
  useInstances: () => ({ data: [{ id: 'a', name: 'MariaDB-Lab', enabled: true, status: 'ok', config: {} }] }),
}));

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:mysql-manager', fr, true, true);
  i18n.addResourceBundle('en', 'mod:mysql-manager', en, true, true);
  await i18n.changeLanguage('fr');
});

beforeEach(() => {
  apiFetch.mockReset();
  allowWrite = false; snapOver = {};
  apiFetch.mockImplementation(async (url: string) => {
    if (url.endsWith('/latest')) return { snapshot: snap(snapOver), allowWriteQueries: allowWrite };
    if (url.includes('/history')) return { samples: [{ ts: 't1', connections: 30, running: 2, qps: 100, hitPct: 99, blocked: 0 }, { ts: 't2', connections: 40, running: 5, qps: 120, hitPct: 99, blocked: 1 }] };
    if (url.endsWith('/sessions')) return { sessions: [
      { id: 77, user: 'bob', host: 'h:1', db: 'app', command: 'Query', time: 9, state: 'executing', system: false, active: true, long: true, sql: 'select * from big_table where a = 1 order by b' },
      { id: 78, user: 'eve', host: 'h:2', db: 'app', command: 'Query', time: 1, state: 'Waiting for lock', system: false, active: true, long: false, sql: 'update t set a = 1' },
      { id: 79, user: 'idle', host: 'h:3', db: 'app', command: 'Sleep', time: 50, state: '', system: false, active: false, long: false, sql: null },
      { id: 5, user: 'system user', host: '', db: null, command: 'Daemon', time: 99999, state: 'InnoDB purge', system: true, active: true, long: false, sql: null },
    ] };
    if (url.endsWith('/blocking')) return snap().blocking;
    if (url.endsWith('/sessions/cancel') || url.endsWith('/sessions/terminate')) return { ok: true };
    if (url.endsWith('/maintenance/analyze') || url.endsWith('/maintenance/optimize')) return { ok: true };
    if (url.endsWith('/maintenance')) return snap().maintenance;
    if (url.endsWith('/objects')) return { database: 'app', charset: 'utf8mb4', tables: [{ name: 'orders', kind: 'table', engine: 'InnoDB', rows: 1200, dataBytes: 1, indexBytes: 1, freeBytes: 0 }], views: [{ name: 'v_orders', kind: 'view', engine: null, rows: null, dataBytes: 0, indexBytes: 0, freeBytes: 0 }], routines: [{ name: 'sp_x', type: 'PROCEDURE' }] };
    if (url.endsWith('/tables/orders')) return { database: 'app', table: 'orders', kind: 'table', engine: 'InnoDB', rows: 1200, dataBytes: 16384, indexBytes: 16384, freeBytes: 0,
      columns: [{ name: 'id', type: 'int', nullable: false, default: null, key: 'PRI', extra: 'auto_increment' }, { name: 'user_id', type: 'int', nullable: false, default: null, key: 'MUL', extra: null }],
      indexes: [{ name: 'PRIMARY', unique: true, primary: true, type: 'BTREE', columns: ['id'] }], foreignKeys: [{ name: 'fk_u', columns: ['user_id'], refDatabase: 'app', refTable: 'users', refColumns: ['id'], onUpdate: 'RESTRICT', onDelete: 'CASCADE' }] };
    if (url.includes('/preview')) return { columns: ['id'], rows: [{ id: 1 }], hasMore: false, ms: 3, page: 0, pageSize: 100 };
    if (url.endsWith('/query')) return { columns: ['name', 'n'], rows: [{ name: 'a,b', n: 1 }, { name: '=SUM(A1)', n: 2 }], truncated: false, ms: 7 };
    return { ok: true };
  });
});

describe('locales', () => {
  const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v as object, `${p}${k}.`) : [`${p}${k}`]));
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : /\.tsx?$/.test(f) && !f.includes('.test.') ? [join(d, f)] : []));
  it('FR et EN ont exactement les mêmes clés', () => expect(keys(fr).sort()).toEqual(keys(en).sort()));
  it('aucune couleur hexadécimale en dur dans l\'UI du module', () => {
    for (const file of walk(__dirname)) expect(readFileSync(file, 'utf8'), file).not.toMatch(/#[0-9a-fA-F]{3,8}\b(?!\w)/);
  });
  it('toutes les clés statiques utilisées par l\'UI existent', () => {
    const have = new Set(keys(fr).map((k) => k.replace(/_(one|other)$/, '')));
    const used = new Set<string>();
    for (const file of walk(__dirname)) for (const m of readFileSync(file, 'utf8').matchAll(/\bt\('([a-zA-Z][\w.-]*)'/g)) used.add(m[1]);
    expect([...used].filter((k) => !have.has(k))).toEqual([]);
  });
});

describe('utilitaires', () => {
  it('CSV : échappe guillemets/virgules et neutralise l\'injection de formules', () => {
    expect(csvCell('a,b')).toBe('"a,b"'); expect(csvCell('x"y')).toBe('"x""y"'); expect(csvCell(null)).toBe('');
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)"); expect(csvCell('@cmd')).toBe("'@cmd");
    expect(toCsv(['a', 'b'], [{ a: 1, b: '=1' }])).toBe("a,b\r\n1,'=1");
  });
  it('coloration : la concaténation des segments redonne exactement le texte, commentaires # et backticks reconnus', () => {
    for (const sql of ["SELECT 'a\\'b', `Col` FROM t -- fin\nWHERE x > 10.5 /* c */ AND y = 1 # fin", 'select @@version, @x', "SELECT '", '', '€ ≠ é']) {
      expect(highlight(sql).map((s) => s.text).join('')).toBe(sql);
    }
    const segs = highlight('SELECT `from` # where');
    expect(segs.find((s) => s.text === 'SELECT')?.kind).toBe('keyword');
    expect(segs.find((s) => s.text === '`from`')?.kind).toBe('ident');
    expect(segs.find((s) => s.text === '# where')?.kind).toBe('comment');
  });
  it('mise en forme : un saut de ligne avant les clauses, sans toucher aux littéraux', () => {
    expect(formatSql("select a from t where b = 'x from y' order by a")).toBe("select a\nfrom t\nwhere b = 'x from y'\norder by a");
  });
  it('filtres de processus', () => {
    const s = (over: object) => ({ id: 1, active: true, system: false, long: false, ...over }) as unknown as Parameters<typeof matches>[0];
    const w = new Set([2]);
    expect(matches(s({}), 'active', w)).toBe(true); expect(matches(s({ active: false }), 'active', w)).toBe(false); expect(matches(s({ system: true }), 'active', w)).toBe(false);
    expect(matches(s({ long: true }), 'long', w)).toBe(true); expect(matches(s({}), 'long', w)).toBe(false);
    expect(matches(s({ id: 2 }), 'blocked', w)).toBe(true); expect(matches(s({ active: false }), 'all', w)).toBe(true);
  });
});

describe('Widget', () => {
  it('instance unique : en ligne, badge moteur + version, connexions actifs/max, QPS, hit %, taille, badge verrous et requêtes longues', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    expect(await screen.findByTestId('my-widget-hit')).toHaveTextContent('99.2 %');
    expect(screen.getByTestId('my-widget-engine')).toHaveTextContent('MariaDB 11.4.2');
    expect(screen.getByTestId('my-widget-qps')).toHaveTextContent('123');
    expect(screen.getByRole('meter', { name: 'Connexions' })).toHaveAttribute('aria-valuenow', '40');
    expect(screen.getByText('40 / 100')).toBeInTheDocument();
    expect(screen.getByTestId('my-widget-size')).toHaveTextContent(/6[.,]6 Mio/);
    expect(screen.getByTestId('my-badge')).toHaveTextContent('1 verrou bloquant');
    expect(screen.getByTestId('my-badge')).toHaveTextContent('2 requêtes lentes');
  });
  it('sans verrou ni requête longue : aucun badge ; instance injoignable : hors ligne', async () => {
    snapOver = { status: 'down', blocking: { count: 0, maxWaitMs: 0, heads: [], waitingOrphans: [] }, processes: { total: 1, active: 0, longRunning: 0 } };
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="a" mode="single" />);
    await screen.findByTestId('my-widget-hit');
    expect(screen.queryByTestId('my-badge')).toBeNull();
    expect(screen.getByText('Hors ligne')).toBeInTheDocument();
  });
});

describe('Workspace', () => {
  it('en-tête (moteur, uptime, hit, connexions, mode lecture seule) et vue d\'ensemble (KPI, bases, Galera)', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    expect(await screen.findByTestId('my-version')).toHaveTextContent('MariaDB 11.4.2');
    expect(screen.getByTestId('my-uptime')).toHaveTextContent('1 j');
    expect(screen.getByTestId('my-hit')).toHaveTextContent('99.2 %');
    expect(screen.getByTestId('my-conn')).toHaveTextContent('40 / 100');
    expect(screen.getByTestId('my-header-mode')).toHaveTextContent('MODE LECTURE SEULE');
    expect(await screen.findByTestId('my-kpi-qps')).toHaveTextContent('123');
    expect(screen.getAllByTestId('my-database-row')).toHaveLength(2);
    expect(screen.getByTestId('my-alerts')).toHaveTextContent('thread 100');
    expect(screen.getByTestId('my-galera')).toHaveTextContent('3 nœuds · Synced');
  });
  it('mode écriture autorisée affiché dans l\'en-tête', async () => {
    allowWrite = true;
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    expect(await screen.findByTestId('my-header-mode')).toHaveTextContent('ÉCRITURE AUTORISÉE');
  });
  it('processus : filtres, arbre de blocage, thread système protégé, SQL formaté', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: /Processus/ }));
    await waitFor(() => expect(screen.getAllByTestId('my-process-row').length).toBe(2)); // actifs : 77, 78 (Sleep et système exclus)
    expect(screen.getByTestId('my-head-blocker')).toHaveTextContent('bloqueur racine');
    expect(screen.getByTestId('my-blocked-thread')).toHaveTextContent('attend');
    fireEvent.click(screen.getByTestId('my-filter-long'));
    await waitFor(() => expect(screen.getAllByTestId('my-process-row')).toHaveLength(1));
    fireEvent.click(screen.getByTestId('my-sql-toggle'));
    expect(screen.getByTestId('my-sql').textContent).toContain('\nfrom big_table'.replace('from', 'from'));
    fireEvent.click(screen.getByTestId('my-filter-all'));
    await waitFor(() => expect(screen.getAllByTestId('my-process-row')).toHaveLength(4));
    expect(screen.getByText('thread système')).toBeInTheDocument();
    expect(screen.getAllByTestId('my-kill-query')).toHaveLength(3);
  });
  it('processus : fermer la connexion exige de ressaisir l\'identifiant, envoie la confirmation, puis recharge', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: /Processus/ }));
    await waitFor(() => expect(screen.getAllByTestId('my-process-row').length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByTestId('my-kill-connection')[0]);
    const ok = screen.getByTestId('my-confirm');
    expect(ok).toBeDisabled();
    fireEvent.change(screen.getByTestId('my-confirm-input'), { target: { value: '12' } });
    expect(ok).toBeDisabled();
    fireEvent.change(screen.getByTestId('my-confirm-input'), { target: { value: '77' } });
    fireEvent.click(ok);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('/sessions/terminate'), expect.objectContaining({ method: 'POST', json: { processId: 77, confirm: 77 } })));
  });
  it('processus : tuer la requête n\'est pas proposé sur une connexion en veille', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: /Processus/ }));
    fireEvent.click(await screen.findByTestId('my-filter-all'));
    await waitFor(() => expect(screen.getAllByTestId('my-kill-query')).toHaveLength(3));
    expect(screen.getAllByTestId('my-kill-query')[2]).toBeDisabled();
    expect(screen.getAllByTestId('my-kill-query')[0]).toBeEnabled();
  });
  it('explorateur : arbre base → tables/vues/routines, colonnes avec PK/FK, aperçu, SELECT inséré', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: /Explorateur/ }));
    fireEvent.click((await screen.findAllByTestId('my-db-node'))[0]);
    fireEvent.click(await screen.findByText('orders'));
    expect(await screen.findByTestId('my-detail')).toBeInTheDocument();
    expect(await screen.findByTestId('my-columns')).toHaveTextContent('PK');
    expect(screen.getByTestId('my-columns')).toHaveTextContent('FK');
    expect(screen.getByTestId('my-fks')).toHaveTextContent('→ app.users');
    expect(screen.getByText('v_orders')).toBeInTheDocument();
    expect(screen.getByText(/sp_x/)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('my-preview'));
    await waitFor(() => expect(screen.getByTestId('my-result-count')).toHaveTextContent('1 ligne'));
    fireEvent.click(screen.getByTestId('my-insert-select'));
    expect((screen.getByTestId('my-editor') as HTMLTextAreaElement).value).toBe('SELECT * FROM `app`.`orders` LIMIT 100;');
  });
  it('console : badge lecture seule, exécution avec la base active, export CSV (formules neutralisées) et JSON', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: /Explorateur/ }));
    expect(await screen.findByTestId('my-mode')).toHaveTextContent('MODE LECTURE SEULE');
    fireEvent.click(screen.getByTestId('my-run'));
    expect(await screen.findByTestId('my-result')).toBeInTheDocument();
    const call = apiFetch.mock.calls.find((c) => String(c[0]).endsWith('/query'));
    expect(call?.[1].json).toEqual({ sql: 'SELECT VERSION();', database: 'app' });
    const create = vi.fn(() => 'blob:x'); const click = vi.fn();
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(click);
    fireEvent.click(screen.getByTestId('my-export-csv'));
    const blob = create.mock.calls[0] as unknown as [Blob];
    expect(await blob[0].text()).toContain("'=SUM(A1)");
    fireEvent.click(screen.getByTestId('my-export-json'));
    expect(click).toHaveBeenCalledTimes(2);
  });
  it('console : une erreur serveur est affichée sous forme de message traduit, jamais brute', async () => {
    const { ApiError } = await import('@ologicos/sdk');
    apiFetch.mockImplementation(async (url: string) => {
      if (url.endsWith('/latest')) return { snapshot: snap(), allowWriteQueries: false };
      if (url.includes('/history')) return { samples: [] };
      if (url.endsWith('/query')) throw new ApiError(400, 'invalid_input');
      return { ok: true };
    });
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: /Explorateur/ }));
    fireEvent.click(await screen.findByTestId('my-run'));
    expect(await screen.findByTestId('my-query-error')).toHaveTextContent('Entrée invalide');
  });
  it('santé des tables : fragmentation, ANALYZE / OPTIMIZE en deux temps avec la charge utile exacte', async () => {
    const { default: Workspace } = await import('./Workspace');
    render(<Workspace />);
    fireEvent.click(await screen.findByRole('tab', { name: /Santé des tables/ }));
    const row = (await screen.findAllByTestId('my-health-row'))[0];
    expect(row).toHaveTextContent('events');
    expect(row).toHaveTextContent('50.0 %');
    fireEvent.click(screen.getAllByTestId('my-optimize')[0]);
    fireEvent.click(screen.getByTestId('my-health-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('/maintenance/optimize'), expect.objectContaining({ method: 'POST', json: { database: 'app', table: 'events' } })));
    fireEvent.click(screen.getAllByTestId('my-analyze')[0]);
    fireEvent.click(screen.getByTestId('my-health-confirm'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('/maintenance/analyze'), expect.objectContaining({ json: { database: 'app', table: 'events' } })));
  });
});

describe('Settings', () => {
  const inst = { id: 'a', moduleId: 'mysql-manager', name: 'MariaDB-Lab', enabled: true, config: { host: 'db1.lab', port: 3306, defaultDatabase: '', username: 'ologicos_monitor', password: '********', sslEnabled: true, ignoreSslErrors: true, allowWriteQueries: false }, status: 'ok' as const, lastSeenAt: null, tags: [], createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };
  it('mot de passe jamais pré-rempli ni renvoyé, test de connexion, enregistrement sans mot de passe vide', async () => {
    apiFetch.mockImplementation(async (url: string) => (url.endsWith('/test-connection') ? { ok: true, engine: 'MariaDB', version: '11.4.2', hostname: 'db1', readOnly: false, databases: ['a', 'b'], uptimeSec: 5, ms: 3 } : { ok: true }));
    const { default: Settings } = await import('./Settings');
    const onClose = vi.fn();
    render(<Settings moduleId="mysql-manager" instance={inst} onClose={onClose} />);
    expect((screen.getByPlaceholderText('Laisser vide pour conserver le mot de passe enregistré') as HTMLInputElement).value).toBe('');
    fireEvent.click(screen.getByTestId('my-test'));
    expect(await screen.findByTestId('my-test-result')).toHaveTextContent('MariaDB 11.4.2 · 2 base(s)');
    expect(apiFetch.mock.calls.find((c) => String(c[0]).endsWith('/test-connection'))?.[1].json).not.toHaveProperty('password');
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const patch = apiFetch.mock.calls.find((c) => String(c[1]?.method) === 'PATCH');
    expect(patch?.[1].json.config).not.toHaveProperty('password');
    expect(patch?.[1].json.config).toMatchObject({ host: 'db1.lab', port: 3306, sslEnabled: true, ignoreSslErrors: true, allowWriteQueries: false });
  });
  it('création : champs obligatoires, hôte validé, test désactivé tant que le formulaire est invalide', async () => {
    const { default: Settings } = await import('./Settings');
    render(<Settings moduleId="mysql-manager" instance={null} onClose={() => undefined} />);
    expect(screen.getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
    expect(screen.getByTestId('my-test')).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Hôte/), { target: { value: 'bad host;' } });
    expect(screen.getAllByText('Valeur invalide.').length).toBeGreaterThan(0);
  });
  it('écriture autorisée : avertissement affiché', async () => {
    const { default: Settings } = await import('./Settings');
    render(<Settings moduleId="mysql-manager" instance={inst} onClose={() => undefined} />);
    fireEvent.click(screen.getByLabelText(/Autoriser les requêtes d'écriture/));
    expect(screen.getByText(/seront possibles pour les administrateurs/)).toBeInTheDocument();
  });
});
