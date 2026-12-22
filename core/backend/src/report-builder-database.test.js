// Section `database_query_report` : transformation, validation, moteur, exports et droits d'accès.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transformDataset, sortRows, aggregate, shrinkTree } from '../../../modules-pro/report-builder/backend/dataReportEngine.js';
import { validateTemplate, validateDatabaseConfig } from '../../../modules-pro/report-builder/backend/validate.js';
import { generateReport, modulesOf } from '../../../modules-pro/report-builder/backend/engine.js';
import { buildDocument } from '../../../modules-pro/report-builder/backend/doc.js';
import { exportArchive } from '../../../modules-pro/report-builder/backend/exporter.js';
import { exportCsv } from '../../../modules-pro/report-builder/backend/export-csv.js';
import { buildDigest } from '../../../modules-pro/report-builder/backend/digest.js';
import { createRoutes } from '../../../modules-pro/report-builder/backend/routes.js';
import * as mcpTools from '../../../modules-pro/report-builder/backend/mcp.js';
import { printReport } from '../../../modules-homelab/printers/backend/mcp.js';

const SALES = [
  { region: 'Nord', vendeur: 'Zoé', ca: 100, date: '2026-03-02' },
  { region: 'Nord', vendeur: 'Émile', ca: 300, date: '2026-03-01' },
  { region: 'Nord', vendeur: 'Émile', ca: 50, date: '2026-03-09' },
  { region: 'Sud', vendeur: 'Ana', ca: 1000, date: '2026-03-04' },
  { region: null, vendeur: 'Bob', ca: null, date: null },
];
const config = (over = {}) => validateDatabaseConfig({
  source: { moduleId: 'mongodb-manager', instanceId: 'm1', database: 'commerce' },
  query: { mode: 'find', collection: 'ventes' },
  columns: [{ field: 'vendeur', label: 'Vendeur' }, { field: 'date', label: 'Date', format: 'date' }, { field: 'ca', label: 'CA', format: 'currency' }],
  groupBy: [{ field: 'region', label: 'Région', sortByAggregation: { index: 0, direction: 'desc' } }, { field: 'vendeur', label: 'Vendeur', sortByAggregation: { index: 0, direction: 'desc' } }],
  aggregations: [{ field: 'ca', operation: 'sum', label: 'CA' }],
  sortBy: [{ field: 'ca', direction: 'desc' }],
  ...over,
}, 'config');

// ── Transformation ───────────────────────────────────────────────────────────
test('tri : nombres en texte, dates ISO, accents, vides en dernier dans les deux sens', () => {
  const by = (rows, direction) => sortRows(rows.map((v) => ({ v })), [{ field: 'v', direction }]).map((r) => r.v);
  assert.deepEqual(by(['10', '9', '100.5'], 'asc'), ['9', '10', '100.5']);
  assert.deepEqual(by(['2026-01-02T00:00:00.000Z', '2025-12-31', '2026-01-01'], 'asc'), ['2025-12-31', '2026-01-01', '2026-01-02T00:00:00.000Z']);
  assert.deepEqual(by(['zèbre', 'Étoile', 'abricot'], 'asc'), ['abricot', 'Étoile', 'zèbre']);
  assert.deepEqual(by([null, 2, 1], 'asc'), [1, 2, null]);
  assert.deepEqual(by([null, 1, 2], 'desc'), [2, 1, null]);
  assert.deepEqual(sortRows([{ v: 1 }, { v: null }], [{ field: 'v', direction: 'asc', nullsLast: false }]).map((r) => r.v), [null, 1]);
});

test('tri : multi-critères, stable, sans muter l\'entrée', () => {
  const rows = [{ a: 1, b: 'x', i: 0 }, { a: 2, b: 'x', i: 1 }, { a: 1, b: 'y', i: 2 }, { a: 1, b: 'x', i: 3 }];
  assert.deepEqual(sortRows(rows, [{ field: 'b', direction: 'asc' }, { field: 'a', direction: 'desc' }]).map((r) => r.i), [1, 0, 3, 2]);
  assert.deepEqual(rows.map((r) => r.i), [0, 1, 2, 3]);
});

test('agrégats : count, sum, avg, min, max ; valeurs vides ou non numériques ignorées', () => {
  const rows = [{ x: '0.1' }, { x: 0.2 }, { x: null }, { x: 'n/a' }, {}];
  const ops = ['count', 'sum', 'avg', 'min', 'max'].map((operation) => ({ field: 'x', operation }));
  assert.deepEqual(aggregate(rows, ops), [3, 0.3, 0.15, 0.1, 0.2]);
  assert.deepEqual(aggregate(rows, [{ field: '*', operation: 'count' }]), [5]);
  assert.deepEqual(aggregate([], [{ field: 'x', operation: 'avg' }]), [null]);
});

test('regroupement : deux niveaux, sous-totaux, total général, groupes triés par agrégat', () => {
  const d = transformDataset(SALES, config());
  assert.deepEqual(d.tree.aggs, [1450]);
  assert.equal(d.tree.count, 5);
  assert.deepEqual(d.tree.children.map((g) => [g.key, g.count, g.aggs[0]]), [['Sud', 1, 1000], ['Nord', 3, 450], [null, 1, null]]);
  const nord = d.tree.children[1];
  assert.deepEqual(nord.children.map((g) => [g.key, g.aggs[0]]), [['Émile', 350], ['Zoé', 100]]);
  assert.deepEqual(nord.children[0].rows, [['Émile', '2026-03-01', 300], ['Émile', '2026-03-09', 50]]);
});

test('regroupement : trois niveaux, la moyenne est calculée depuis les lignes', () => {
  const rows = [{ a: 'x', b: 'p', c: 1, v: 10 }, { a: 'x', b: 'q', c: 1, v: 20 }, { a: 'x', b: 'q', c: 2, v: 60 }];
  const d = transformDataset(rows, config({ columns: [{ field: 'v' }], groupBy: [{ field: 'a' }, { field: 'b' }, { field: 'c', sortDirection: 'desc' }], aggregations: [{ field: 'v', operation: 'avg' }], sortBy: [] }));
  assert.deepEqual(d.tree.aggs, [30]);
  assert.deepEqual(d.tree.children[0].children.map((g) => g.aggs[0]), [10, 40]);
  assert.deepEqual(d.tree.children[0].children[1].children.map((g) => g.key), [2, 1]);
});

test('summaryOnly : aucune ligne de détail conservée ; seules les colonnes affichées sont gardées sinon', () => {
  assert.ok(!JSON.stringify(transformDataset(SALES, config({ summaryOnly: true }))).includes('2026-03'));
  const d = transformDataset([{ nom: 'a', nas: 'CONFIDENTIEL' }], config({ columns: [{ field: 'nom' }], groupBy: [], aggregations: [], sortBy: [] }));
  assert.ok(!JSON.stringify(d).includes('CONFIDENTIEL'));
});

test('shrinkTree : lignes réduites, agrégats intacts', () => {
  const d = transformDataset(SALES, config());
  assert.equal(shrinkTree(d, 2), true);
  assert.equal(d.displayTruncated, true);
  assert.deepEqual(d.tree.aggs, [1450]);
});

// ── Validation ───────────────────────────────────────────────────────────────
const invalid = {
  'module inconnu': { source: { moduleId: 'truenas', instanceId: 'x', database: 'd' } },
  'mode SQL sur MongoDB': { query: { mode: 'sql', sql: 'SELECT 1' } },
  'pipeline $out': { query: { mode: 'aggregate', collection: 'v', aggregationPipeline: [{ $out: 'x' }] } },
  'pipeline $merge imbriqué': { query: { mode: 'aggregate', collection: 'v', aggregationPipeline: [{ $facet: { a: [{ $merge: 'x' }] } }] } },
  'filtre illisible': { query: { mode: 'find', collection: 'v', filterJson: '{oops' } },
  'aucune colonne': { columns: [] },
  'colonne en double': { columns: [{ field: 'a' }, { field: 'a' }] },
  'quatre niveaux': { groupBy: ['a', 'b', 'c', 'd'].map((field) => ({ field })) },
  'tri par agrégat inexistant': { groupBy: [{ field: 'a', sortByAggregation: { index: 4 } }] },
  'somme sur *': { aggregations: [{ field: '*', operation: 'sum' }], groupBy: [] },
  'synthèse sans groupe': { groupBy: [], summaryOnly: true },
  'plafond dépassé': { maxRows: 50_000 },
  'clé inconnue': { raw: 'x' },
};
for (const [label, over] of Object.entries(invalid)) test(`validation : ${label} → refusé`, () => assert.throws(() => config(over), { code: 'invalid_input' }));

test('validation : SQL qui ne commence pas par SELECT/WITH refusé dès l\'enregistrement', () => {
  const pg = { source: { moduleId: 'postgres-manager', instanceId: 'p', database: 'd' }, groupBy: [], aggregations: [], sortBy: [] };
  assert.throws(() => config({ ...pg, query: { mode: 'sql', sql: 'DROP TABLE t' } }), { code: 'invalid_input' });
  assert.equal(config({ ...pg, query: { mode: 'sql', sql: 'select 1' } }).query.mode, 'sql');
  assert.throws(() => config({ ...pg, query: { mode: 'table', name: 't' } }), { code: 'invalid_input' }); // schéma requis hors MySQL
});

test('validation : filtre et pipeline sont stockés en texte, et la configuration validée se revalide à l\'identique', () => {
  const c = config({ query: { mode: 'aggregate', collection: 'v', aggregationPipeline: [{ $match: { ok: true } }] } });
  assert.equal(c.query.aggregationPipeline, '[{"$match":{"ok":true}}]');
  assert.deepEqual(validateDatabaseConfig(c, 'config'), c);
});

// ── Moteur & rendu ───────────────────────────────────────────────────────────
const template = (cfg = config()) => ({ name: 'Ventes', sections: [{ id: 'db1', type: 'database_query_report', config: cfg }] });
function fakeCtx({ rows = SALES, truncated = false, error = null } = {}) {
  const calls = []; const docs = { templates: [], archives: [] };
  const col = (n) => ({
    findOne: async (f) => docs[n]?.find((d) => d.id === f.id) ?? null,
    insertOne: async (d) => { docs[n].push(structuredClone(d)); },
    updateOne: async () => ({ matchedCount: 1 }),
    deleteOne: async () => ({ deletedCount: 1 }),
    find: () => ({ sort() { return this; }, limit() { return this; }, toArray: async () => [...(docs[n] ?? [])] }),
  });
  return {
    calls, docs,
    db: { forInstance: () => ({ collection: col }), collection: () => ({ createIndex: async () => {} }) },
    events: { emit() {} }, logger: { warn() {} },
    mcp: {
      listTools: () => [],
      async callTool(name, args, o) {
        calls.push({ name, args, o });
        if (name === 'ologicos_list_instances') return { found: true, isError: false, value: args.moduleId === 'mongodb-manager' ? [{ instanceId: 'm1', name: 'Commerce', enabled: true }] : [] };
        if (error) return { found: true, isError: true, message: error };
        return { found: true, isError: false, value: { columns: [], rows, truncated } };
      },
    },
  };
}
const INST = { id: 'inst1', config: {} };
const run = (ctx, opts = {}) => generateReport(ctx, INST, { template: template(), persist: false, ...opts });

test('moteur : appel interne, lecture seule, borné au seul module de base', async () => {
  const ctx = fakeCtx();
  const a = await run(ctx);
  assert.equal(a.status, 'ok');
  assert.deepEqual(modulesOf(a.templateSnapshot), ['mongodb-manager']);
  const [call] = ctx.calls;
  assert.equal(call.name, 'mongodb_manager_report_extract');
  assert.deepEqual([call.o.modules, call.o.readOnly, call.o.internal], [['mongodb-manager'], true, true]);
  assert.deepEqual(call.args.fields.sort(), ['ca', 'date', 'region', 'vendeur']);
  assert.equal(call.args.maxRows, 5000);
  assert.ok(!('period' in call.args));
});

test('moteur : periodField transmet la période du rapport', async () => {
  const ctx = fakeCtx();
  await run(ctx, { template: template(config({ query: { mode: 'find', collection: 'ventes', periodField: 'date' } })), period: { periodDays: 30 } });
  const { from, to } = ctx.calls[0].args.period;
  assert.equal(Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000), 30);
});

test('moteur : sans droit sur le module de base, aucun appel et section indisponible', async () => {
  const ctx = fakeCtx();
  const a = await run(ctx, { actor: { id: 'u', role: 'operator', allowedModules: ['report-builder'] } });
  assert.equal(a.resolvedData.db1.status, 'unavailable');
  assert.equal(ctx.calls.length, 0);
});

test('moteur : un délai dépassé côté module donne le statut timeout', async () => {
  assert.equal((await run(fakeCtx({ error: 'TIMEOUT' }))).resolvedData.db1.status, 'timeout');
});

test('moteur : l\'aperçu automatique n\'interroge aucune base', async () => {
  const ctx = fakeCtx();
  const a = await run(ctx, { skipDatabase: true });
  assert.equal(ctx.calls.length, 0);
  assert.match(buildDocument(a, { lang: 'fr' }).blocks[0].message, /Aperçu en direct/);
});

test('synthèse IA : aucune valeur extraite n\'entre dans le digest', async () => {
  const a = await run(fakeCtx());
  const digest = buildDigest(a.templateSnapshot, a.resolvedData, 'fr');
  for (const secret of ['Émile', 'Zoé', 'Nord', '1000', '1450']) assert.ok(!digest.includes(secret), secret);
});

test('rendu : en-têtes de groupes, sous-totaux sous leur colonne, total général', async () => {
  const b = buildDocument(await run(fakeCtx()), { lang: 'fr' }).blocks[0];
  assert.equal(b.kind, 'data-table');
  assert.deepEqual(b.rows[0], { t: 'group', level: 0, text: 'Région : Sud', pageBreak: false });
  assert.equal(b.rows[1].level, 1);
  const total = b.rows.at(-1);
  assert.equal(total.t, 'total');
  assert.equal(total.label, 'Total général (5)');
  assert.equal(total.span, 2);
  assert.match(total.cells[0], /1\s450,00\s\$/);
  assert.ok(b.rows.some((r) => r.t === 'group' && r.text === 'Région : (vide)'));
});

test('rendu : synthèse seule → une ligne par groupe feuille + sous-totaux', async () => {
  const b = buildDocument(await run(fakeCtx(), { template: template(config({ summaryOnly: true })) }), { lang: 'en' }).blocks[0];
  assert.deepEqual(b.columns.map((c) => c.label), ['Région', 'Vendeur', 'Count', 'CA']);
  assert.equal(b.rows.filter((r) => r.t === 'row').length, 4);
  assert.equal(b.rows.filter((r) => r.t === 'subtotal').length, 3);
});

test('rendu : une extraction plafonnée affiche un avertissement', async () => {
  const b = buildDocument(await run(fakeCtx({ truncated: true })), { lang: 'fr' }).blocks[0];
  assert.match(b.notes[0], /5 premières lignes/);
});

// ── Exports ──────────────────────────────────────────────────────────────────
const archive = async (rows = SALES, cfg = config()) => ({ ...(await run(fakeCtx({ rows }), { template: template(cfg) })), id: 'a1' });

test('export HTML : valeurs échappées, en-tête de tableau, saut de page entre groupes', async () => {
  const rows = [{ region: '<script>alert(1)</script>', vendeur: 'a', ca: 1 }, { region: 'b', vendeur: 'b', ca: 2 }];
  const html = exportArchive(await archive(rows, config({ groupBy: [{ field: 'region', pageBreakBetweenGroups: true }] })), 'html', { lang: 'fr' }).body;
  assert.ok(!html.includes('<script>alert'));
  assert.match(html, /<thead>/);
  assert.match(html, /table class="data brk"/);
});

test('export Markdown : tableau avec total général', async () => {
  assert.match(exportArchive(await archive(), 'md', { lang: 'fr' }).body, /Total général \(5\)/);
});

test('export PDF : document valide sur plusieurs pages', async () => {
  const rows = Array.from({ length: 400 }, (_, i) => ({ region: `R${i % 3}`, vendeur: `V${i % 7}`, ca: i, date: '2026-03-01' }));
  const chunks = [];
  for await (const c of exportArchive(await archive(rows), 'pdf', { lang: 'fr' }).body) chunks.push(c);
  const pdf = Buffer.concat(chunks);
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.ok((pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length > 5);
});

test('export CSV : BOM, séparateur FR, niveaux en préfixe, virgule décimale', async () => {
  const rows = [{ region: 'Nord', vendeur: 'Ana; "la cheffe"', ca: 12.5, date: '2026-03-01' }];
  const out = exportArchive(await archive(rows), 'csv', { lang: 'fr' });
  assert.equal(out.mime, 'text/csv; charset=utf-8');
  assert.match(out.name, /\.csv$/);
  assert.equal(out.body, '﻿Région;Vendeur;Vendeur;Date;CA\r\nNord;"Ana; ""la cheffe""";"Ana; ""la cheffe""";2026-03-01;12,5\r\n');
});

test('export CSV : injection de formules neutralisée, nombres négatifs intacts', async () => {
  const cfg = config({ columns: [{ field: 'vendeur' }, { field: 'ca', format: 'number' }], groupBy: [], aggregations: [], sortBy: [] });
  const rows = [{ vendeur: '=HYPERLINK("http://x")', ca: '-4.5' }, { vendeur: '@cmd', ca: -3 }, { vendeur: '+1', ca: '=1+1' }];
  const body = exportCsv(await archive(rows, cfg), { lang: 'en' });
  assert.equal(body, '﻿vendeur,ca\r\n"\'=HYPERLINK(""http://x"")",-4.5\r\n\'@cmd,-3\r\n\'+1,\'=1+1\r\n');
});

test('export CSV : archive sans section de données → 404', () => {
  assert.throws(() => exportCsv({ templateSnapshot: { sections: [] }, resolvedData: {} }), { statusCode: 404 });
});

// ── Droits : routes ──────────────────────────────────────────────────────────
async function routes(ctx) {
  const map = new Map();
  const reg = (m) => (path, opts, h) => map.set(`${m} ${path}`, { opts, h });
  await createRoutes({ ...ctx, getInstance: async () => INST, router: { get: reg('GET'), post: reg('POST'), put: reg('PUT'), delete: reg('DELETE'), requireRole: (...roles) => Object.assign(async () => {}, { roles }) } });
  return (key, req) => {
    const reply = { statusCode: 200, code(c) { this.statusCode = c; return this; }, send(b) { return { status: this.statusCode, body: b }; } };
    return Promise.resolve(map.get(key).h({ params: { id: 'inst1' }, query: {}, ...req }, reply));
  };
}
const admin = { role: 'admin' };
const restricted = { role: 'operator', allowedModules: ['report-builder'] };
const DB = '/instances/:id/db-sources';

test('routes : db-sources ne liste que les modules autorisés', async () => {
  const call = await routes(fakeCtx());
  assert.deepEqual((await call(`GET ${DB}`, { currentUser: admin })).map((s) => [s.moduleId, s.name]), [['mongodb-manager', 'Commerce']]);
  assert.deepEqual(await call(`GET ${DB}`, { currentUser: restricted }), []);
});

test('routes : schéma et aperçu refusés sans accès au module de base, sans aucun appel', async () => {
  const ctx = fakeCtx();
  const call = await routes(ctx);
  await assert.rejects(call(`GET ${DB}/:moduleId/:instanceId/schema`, { currentUser: restricted, params: { id: 'inst1', moduleId: 'mongodb-manager', instanceId: 'm1' } }), { statusCode: 403 });
  await assert.rejects(call(`POST ${DB}/preview`, { currentUser: restricted, body: { config: config() } }), { statusCode: 403 });
  assert.equal(ctx.calls.length, 0);
});

test('routes : l\'aperçu force 25 lignes, quoi que demande le client', async () => {
  const ctx = fakeCtx();
  const call = await routes(ctx);
  const doc = await call(`POST ${DB}/preview`, { currentUser: admin, body: { config: config({ maxRows: 10_000 }) } });
  assert.equal(doc.blocks[0].kind, 'data-table');
  assert.equal(ctx.calls[0].args.maxRows, 25);
});

test('routes : une erreur de la base remonte en code générique', async () => {
  const call = await routes(fakeCtx({ error: 'AUTH' }));
  assert.deepEqual(await call(`POST ${DB}/preview`, { currentUser: admin, body: { config: config() } }), { status: 422, body: { error: 'AUTH', message: 'AUTH' } });
});

test('routes : un opérateur sans accès à la base ne peut ni créer, ni lire, ni modifier, ni générer, ni supprimer un tel modèle', async () => {
  const ctx = fakeCtx();
  ctx.docs.templates.push({ id: 't1', ...validateTemplate(template()) });
  const call = await routes(ctx);
  const req = { currentUser: restricted, params: { id: 'inst1', tid: 't1' }, body: template() };
  await assert.rejects(call('POST /instances/:id/templates', req), { statusCode: 403 });
  for (const k of ['GET /instances/:id/templates/:tid', 'DELETE /instances/:id/templates/:tid', 'POST /instances/:id/templates/:tid/generate']) await assert.rejects(call(k, req), { statusCode: 404 }, k);
  await assert.rejects(call('PUT /instances/:id/templates/:tid', { ...req, body: { name: 'x', sections: [{ id: 'n', type: 'text-notes', config: {} }] } }), { statusCode: 404 });
  assert.deepEqual(await call('GET /instances/:id/templates', req), []);
  assert.equal((await call('GET /instances/:id/templates', { currentUser: admin })).length, 1);
});

// ── Droits : MCP ─────────────────────────────────────────────────────────────
const mcpCtx = (ctx, modules) => ({ ...ctx, instance: INST, principal: { modules } });

test('MCP : un appelant limité à report-builder ne lit aucune base via un modèle existant', async () => {
  const ctx = fakeCtx();
  ctx.docs.templates.push({ id: 't1', ...validateTemplate(template()) });
  await assert.rejects(mcpTools.generate({ templateId: 't1' }, mcpCtx(ctx, ['report-builder'])));
  assert.ok(!ctx.calls.some((c) => c.name.endsWith('_report_extract')));
  const ok = await mcpTools.generate({ templateId: 't1' }, mcpCtx(ctx, ['*']));
  assert.equal(ok.status, 'ok');
});

test('MCP : création d\'un modèle sur une base hors portée refusée', async () => {
  const ctx = fakeCtx();
  await assert.rejects(mcpTools.createTemplate({ name: 'x', sections: template().sections }, mcpCtx(ctx, ['report-builder'])), { code: 'FORBIDDEN' });
  assert.equal(ctx.docs.templates.length, 0);
});

test('MCP : impression d\'une archive contenant des données hors portée refusée', async () => {
  const ctx = fakeCtx();
  ctx.docs.archives.push({ id: 'a1', modulesUsed: ['mongodb-manager'] });
  await assert.rejects(mcpTools.printArchiveTool({ archiveId: 'a1', printerInstanceId: 'p1' }, mcpCtx(ctx, ['report-builder'])), { code: 'not_found' });
});

test('printers : la portée de l\'appelant est relayée à report-builder', async () => {
  const seen = [];
  const ctx = (modules) => ({
    instance: { id: 'p1' }, principal: { modules },
    mcp: { callTool: async (name, _args, o) => {
      if (name === 'ologicos_list_instances') return { value: [{ instanceId: 'rb1' }] };
      seen.push(o.modules);
      return { found: true, isError: false, value: { ok: true } };
    } },
  });
  await printReport({ archiveId: 'a1' }, ctx(['printers']));
  await printReport({ archiveId: 'a1' }, ctx(['*']));
  assert.deepEqual(seen, [['report-builder', 'printers'], ['*']]);
});

test('MCP : découverte des schémas bornée à la portée du principal', async () => {
  const ctx = fakeCtx();
  assert.deepEqual((await mcpTools.listDatabaseSchemas({}, mcpCtx(ctx, ['*']))).instances.map((i) => i.instanceId), ['m1']);
  assert.deepEqual((await mcpTools.listDatabaseSchemas({}, mcpCtx(ctx, ['report-builder']))).instances, []);
  const before = ctx.calls.length;
  await assert.rejects(mcpTools.listDatabaseSchemas({ moduleId: 'mongodb-manager', instanceId: 'm1' }, mcpCtx(ctx, ['report-builder'])), { code: 'FORBIDDEN' });
  assert.equal(ctx.calls.length, before);
  await mcpTools.listDatabaseSchemas({ moduleId: 'mongodb-manager', instanceId: 'm1', database: 'commerce' }, mcpCtx(ctx, ['mongodb-manager']));
  assert.deepEqual([ctx.calls.at(-1).name, ctx.calls.at(-1).o.internal], ['mongodb_manager_report_introspect', true]);
});

test('MCP : une section invalide renvoie le champ fautif au Co-Pilote', async () => {
  const bad = template();
  bad.sections[0].config = { ...bad.sections[0].config, columns: [] };
  await assert.rejects(mcpTools.createTemplate({ name: 'x', sections: bad.sections }, mcpCtx(fakeCtx(), ['*'])), /invalid_input: sections\[0\]\.config\.columns/);
});

test('routes : detect renvoie les colonnes de la requête sans exiger de mise en forme', async () => {
  const ctx = fakeCtx();
  const inner = ctx.mcp.callTool;
  ctx.mcp.callTool = async (...a) => { await inner(...a); return { found: true, isError: false, value: { columns: ['client', 'montant'], rows: [], truncated: false } }; };
  const call = await routes(ctx);
  const body = { detect: true, config: { source: { moduleId: 'postgres-manager', instanceId: 'pg1', database: 'ventes' }, query: { mode: 'sql', sql: 'SELECT client, montant FROM f' } } };
  assert.deepEqual(await call(`POST ${DB}/preview`, { currentUser: admin, body }), { fields: ['client', 'montant'] });
  assert.equal(ctx.calls.at(-1).args.maxRows, 25);
  await assert.rejects(call(`POST ${DB}/preview`, { currentUser: restricted, body }), { statusCode: 403 });
});
