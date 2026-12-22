// Module report-builder : validation, planification, moteur (résilience, lecture seule, RBAC), exports, immutabilité, manifeste.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Ajv from 'ajv';
import { validateTemplate, validatePeriod } from '../../../modules-pro/report-builder/backend/validate.js';
import { PRESETS } from '../../../modules-pro/report-builder/backend/presets.js';
import { lastSlot, nextSlot } from '../../../modules-pro/report-builder/backend/schedule.js';
import { generateReport, modulesOf } from '../../../modules-pro/report-builder/backend/engine.js';
import { exportArchive } from '../../../modules-pro/report-builder/backend/exporter.js';
import { buildDocument, parseMarkdown } from '../../../modules-pro/report-builder/backend/doc.js';
import { validateLogo, settingsOf } from '../../../modules-pro/report-builder/backend/store.js';
import { toExpr, parsePath, buildPipeline } from '../../../modules-pro/report-builder/backend/chart-query.js';
import { canReadFor, canSeeArchive } from '../../../modules-pro/report-builder/backend/routes.js';
import { evalKpi, SOURCES } from '../../../modules-pro/report-builder/backend/sources.js';
import * as jobs from '../../../modules-pro/report-builder/backend/jobs.js';
import { moduleUrl } from './test-module-paths.js';

const ROOT = path.resolve(import.meta.dirname, '../../../modules-pro/report-builder');
const preset = (i) => { const { presetId, ...t } = PRESETS[i]; return t; };

// ── Faux ctx : base en mémoire + outils MCP simulés ──────────────────────────
function memCol() {
  const rows = [];
  const match = (r, f) => Object.entries(f).every(([k, v]) => (v && typeof v === 'object' && !(v instanceof Date) ? Object.entries(v).every(([op, x]) => (op === '$lt' ? r[k] < x : op === '$gte' ? r[k] >= x : op === '$lte' ? r[k] <= x : true)) : r[k] === v));
  const cur = (list) => ({ sort(s) { const [[k, d]] = Object.entries(s); list.sort((a, b) => (a[k] > b[k] ? d : -d)); return this; }, limit(n) { list.splice(n); return this; }, toArray: async () => list });
  return {
    rows,
    find: (f = {}) => cur(rows.filter((r) => match(r, f)).map((r) => ({ ...r }))),
    findOne: async (f) => { const r = rows.find((x) => match(x, f)); return r ? { ...r } : null; },
    insertOne: async (d) => { rows.push({ ...d }); },
    updateOne: async (f, u, o) => { const r = rows.find((x) => match(x, f)); if (r) { Object.assign(r, u.$set ?? {}); for (const [k, v] of Object.entries(u.$push ?? {})) (r[k] ??= []).push(v); return { matchedCount: 1 }; } if (o?.upsert) rows.push({ ...f, ...u.$set }); return { matchedCount: 0 }; },
    deleteOne: async (f) => { const i = rows.findIndex((x) => match(x, f)); if (i >= 0) rows.splice(i, 1); return { deletedCount: i >= 0 ? 1 : 0 }; },
    deleteMany: async (f) => { let n = 0; for (let i = rows.length - 1; i >= 0; i--) if (match(rows[i], f)) { rows.splice(i, 1); n++; } return { deletedCount: n }; },
  };
}
function fakeCtx({ tools = {}, instances = {} } = {}) {
  const cols = new Map(); const calls = []; const events = [];
  const col = (n) => { if (!cols.has(n)) cols.set(n, memCol()); return cols.get(n); };
  return {
    calls, emitted: events, cols,
    db: { forInstance: (iid) => ({ collection: (n) => { const c = col(n); const w = (f = {}) => ({ ...f, instanceId: iid }); return { find: (f, o) => c.find(w(f), o), findOne: (f) => c.findOne(w(f)), insertOne: (d) => c.insertOne({ ...d, instanceId: iid }), updateOne: (f, u, o) => c.updateOne(w(f), u, o), deleteOne: (f) => c.deleteOne(w(f)), deleteMany: (f) => c.deleteMany(w(f)) }; } }), collection: col },
    events: { emit: (type, payload, o) => events.push({ type, payload, o }) },
    logger: { warn() {}, error() {} },
    metrics: { collection() { throw Object.assign(new Error('x'), { code: 'unknown_collection' }); } },
    mcp: {
      async callTool(name, args, o) {
        calls.push({ name, args, o });
        if (name === 'ologicos_list_instances') return { found: true, isError: false, value: instances[args.moduleId] ?? [] };
        const h = tools[name];
        if (!h) return { found: false };
        try { return { found: true, isError: false, value: await h(args) }; } catch { return { found: true, isError: true, message: 'boom' }; }
      },
    },
  };
}
const INST = { id: 'inst1', config: {} };
const PVE = [{ instanceId: 'p1', name: 'pve', enabled: true }];
const guests = () => ({ guests: [{ name: 'vm1', node: 'n', type: 'qemu', status: 'running', cpuPct: 10, memPct: 20, uptimeSec: 90000 }, { name: 'vm2', status: 'stopped' }] });
const okTools = {
  proxmox_ve_list_guests: guests,
  proxmox_ve_get_cluster_summary: () => ({ totals: { nodesOnline: 1, cpuPct: 12, memPct: 40 }, storages: [{ id: 'local', type: 'dir', status: 'ok', pct: 50 }] }),
  ologicos_get_recent_events: () => [{ ts: new Date(Date.now() - 3_600_000).toISOString(), type: 'proxmox-ve.alert', severity: 'warning', moduleId: 'proxmox-ve' }],
};
const mini = () => ({ ...preset(0), sections: [
  { id: 'k', type: 'kpi-grid', config: { items: [{ sourceId: 'proxmox-guests', kpi: 'guestsRunning' }, { sourceId: 'proxmox-guests', kpi: 'guestsTotal' }] } },
  { id: 't', type: 'module-table', config: { sourceId: 'proxmox-guests', columns: ['name', 'status'], limit: 10 } },
  { id: 'b', type: 'module-table', config: { sourceId: 'backup-noncompliant', columns: ['name'], limit: 10 } },
  { id: 'a', type: 'alerts-digest', config: { modules: ['proxmox-ve'], minSeverity: 'warning' } },
] });

test('sources de mises à jour : ligne racine, appel de parc unique, booléens et instance manquante', async () => {
  const two = [{ instanceId: 'a', name: 'alpha', enabled: true }, { instanceId: 'b', name: 'bravo', enabled: true }];
  const ctx = fakeCtx({
    instances: { 'linux-host-monitor': two, 'proxmox-ve': PVE, windows: two, opnsense: two },
    tools: {
      linux_host_monitor_check_available_updates: (a) => ({ manager: 'apt', total: a.instanceId === 'a' ? 3 : 4, security: 1, kernel: 0, stale: false, ...(a.securityOnly ? { security: [{ name: 'openssl', current: '1', candidate: '2', kernel: false }] } : {}) }),
      proxmox_ve_list_updates: () => ({ nodes: [{ node: 'n1', count: 5, packages: [{ name: 'pve-manager', current: '9.0', candidate: '9.1' }] }, { node: 'n2', count: 0, packages: [] }] }),
      windows_check_updates: (a) => ({ hosts: [{ name: 'dc1', pending: 2, critical: 1, important: 1, ...(a.details ? { updates: [{ title: 'Cumulative', kb: ['5030211'], severity: 'Critical' }] } : {}) }, { name: 'dc2', pending: null, ...(a.details ? { updates: [] } : {}) }] }),
      opnsense_get_update_status: (a) => { if (a.instanceId === 'b') throw new Error('down'); return { version: '26.1', state: 'updates', updates: 6, needsReboot: true, packages: [{ name: 'openssl', current: '3.0.1', next: '3.0.2', reason: 'upgrade' }] }; },
    },
  });
  const ids = ['linux-updates', 'linux-security-packages', 'proxmox-updates', 'proxmox-update-packages', 'windows-updates', 'windows-update-details', 'opnsense-updates', 'opnsense-update-packages'];
  const sections = ids.map((sourceId) => ({ id: sourceId, type: 'module-table', config: { sourceId, columns: SOURCES.find((s) => s.id === sourceId).columns.map((c) => c.key), limit: 50 } }));
  sections.push({ id: 'k', type: 'kpi-grid', config: { items: [{ sourceId: 'linux-updates', kpi: 'linuxPending' }, { sourceId: 'proxmox-updates', kpi: 'proxmoxNodesToUpdate' }, { sourceId: 'windows-updates', kpi: 'windowsHostsToUpdate' }, { sourceId: 'opnsense-updates', kpi: 'opnsensePending' }] } });
  const a = await generateReport(ctx, INST, { template: { ...preset(0), sections }, period: { periodDays: 7 }, persist: false, actor: { id: 'u', role: 'admin', allowedModules: '*' } });
  const d = (id) => a.resolvedData[id].data;
  assert.deepEqual(d('linux-updates').rows.map((r) => [r.instance, r.total]), [['alpha', 3], ['bravo', 4]]);
  assert.deepEqual(d('linux-security-packages').rows.map((r) => r.name), ['openssl', 'openssl']);
  assert.deepEqual(d('proxmox-updates').rows.map((r) => r.count), [5, 0]);
  assert.deepEqual(d('windows-updates').rows.map((r) => r.name), ['dc1', 'dc2']);
  const win = ctx.calls.filter((c) => c.name === 'windows_check_updates');
  assert.deepEqual(win.map((c) => c.args), [{}, { details: true }], 'aucun instanceId : pas de recherche déclenchée sur les hôtes');
  assert.deepEqual(d('proxmox-update-packages').rows, [{ node: 'n1', name: 'pve-manager', current: '9.0', candidate: '9.1', kernel: null, instance: 'pve' }]);
  assert.deepEqual(d('windows-update-details').rows.map((r) => [r.name, r.title, r.kb]), [['dc1', 'Cumulative', ['5030211']]]);
  assert.deepEqual(d('opnsense-update-packages').rows.map((r) => [r.instance, r.name, r.next]), [['alpha', 'openssl', '3.0.2']]);
  assert.equal(d('opnsense-updates').partial, true);
  assert.deepEqual(d('k').items.map((i) => i.value), [7, 1, 1, 6]);
  for (const [lang, yes, warn] of [['fr', 'Oui', /n’ont pas répondu/], ['en', 'Yes', /did not respond/]]) {
    const blocks = buildDocument({ ...a, id: 'x' }, { lang }).blocks;
    const fw = blocks.find((b) => b.id === 'opnsense-updates');
    assert.equal(fw.rows[0][4].text, yes);
    assert.match(fw.note, warn);
    assert.equal(blocks.find((b) => b.id === 'proxmox-updates').note, '');
  }
});

test('validateTemplate : présets valides, clés inconnues et bornes rejetées', () => {
  for (let i = 0; i < PRESETS.length; i++) assert.ok(validateTemplate(preset(i)).sections.length >= 4, PRESETS[i].presetId);
  const base = preset(0);
  assert.throws(() => validateTemplate({ ...base, evil: 1 }), { code: 'invalid_input' });
  assert.throws(() => validateTemplate({ ...base, sections: [] }), { code: 'invalid_input' });
  assert.throws(() => validateTemplate({ ...base, category: 'nope' }), { code: 'invalid_input' });
  const k = (items) => ({ ...base, sections: [{ id: 'k', type: 'kpi-grid', config: { items } }] });
  const it = { sourceId: 'proxmox-guests', kpi: 'guestsTotal' };
  assert.throws(() => validateTemplate(k([it])), { code: 'invalid_input' }); // < 2 KPI
  assert.throws(() => validateTemplate(k(Array(7).fill(it))), { code: 'invalid_input' }); // > 6
  assert.throws(() => validateTemplate(k([it, { sourceId: 'proxmox-guests', kpi: 'inconnu' }])), { code: 'invalid_input' });
  const tbl = (columns) => ({ ...base, sections: [{ id: 't', type: 'module-table', config: { sourceId: 'proxmox-guests', columns } }] });
  assert.throws(() => validateTemplate(tbl(['password'])), { code: 'invalid_input' });
  assert.throws(() => validateTemplate({ ...base, sections: [{ id: 'c', type: 'chart-block', config: { series: [{ moduleId: 'x', instanceId: 'i', metricPath: 'a.__proto__' }] } }] }), { code: 'invalid_input' });
  assert.throws(() => validateTemplate({ ...base, sections: [{ id: 'x', type: 'text-notes', config: { markdown: 'a' } }, { id: 'x', type: 'text-notes', config: {} }] }), { code: 'invalid_input' });
  assert.throws(() => validateTemplate({ ...base, schedule: { enabled: true, dayOfMonth: 31 } }), { code: 'invalid_input' });
});

test('validatePeriod : bornes et période personnalisée', () => {
  const p7 = validatePeriod({ periodDays: 7 }, 1_800_000_000_000);
  assert.equal(p7.periodEnd - p7.periodStart, 7 * 86_400_000);
  assert.throws(() => validatePeriod({ periodDays: 0 }));
  assert.throws(() => validatePeriod({ periodDays: 91 }));
  assert.throws(() => validatePeriod({ from: '2020-01-01', to: '2021-01-01' }));
  assert.throws(() => validatePeriod({ from: 'x', to: 'y' }));
});

test('planification : dernier créneau échu et prochain', () => {
  const now = new Date(2026, 11, 13, 10, 5); // dimanche 13/12/2026
  assert.equal(lastSlot({ enabled: false }, now), null);
  assert.equal(lastSlot({ enabled: true, frequency: 'daily', hour: 6 }, now).slot, '2026-12-13T06');
  assert.equal(lastSlot({ enabled: true, frequency: 'daily', hour: 18 }, now).slot, '2026-12-12T18');
  assert.equal(lastSlot({ enabled: true, frequency: 'weekly', dayOfWeek: 1, hour: 6 }, now).slot, '2026-12-07T06');
  assert.equal(lastSlot({ enabled: true, frequency: 'monthly', dayOfMonth: 1, hour: 6 }, now).slot, '2026-12-01T06');
  assert.equal(nextSlot({ enabled: true, frequency: 'weekly', dayOfWeek: 1, hour: 6 }, now).getDay(), 1);
});

test('moteur : sources hors ligne → blocs « indisponibles », rapport archivé ; appels MCP toujours en lecture seule', async () => {
  const ctx = fakeCtx({ tools: okTools, instances: { 'proxmox-ve': PVE } });
  const tpl = await (await import('../../../modules-pro/report-builder/backend/store.js')).saveTemplate(ctx, 'inst1', validateTemplate(mini()));
  const a = await generateReport(ctx, INST, { templateId: tpl.id, period: { periodDays: 7 }, actor: { id: 'u', role: 'admin', allowedModules: '*' } });
  assert.equal(a.status, 'degraded');
  assert.deepEqual(a.failedSections, ['b']); // backup-monitor absent
  assert.equal(a.resolvedData.k.data.items[0].value, 1);
  assert.equal(a.resolvedData.t.data.rows.length, 2);
  assert.equal(a.resolvedData.a.data.total, 1);
  assert.ok(ctx.calls.length > 0 && ctx.calls.every((c) => c.o.readOnly === true), 'tous les appels MCP sont readOnly');
  assert.ok(ctx.emitted.some((e) => e.type === 'report-builder.generated'));
  assert.equal(ctx.cols.get('archives').rows.length, 1);
});

test('moteur : outil en erreur n\'abat pas le rapport ; échec total → 502 sans archive', async () => {
  const ctx = fakeCtx({ tools: { ...okTools, proxmox_ve_list_guests: () => { throw new Error('secret-token-123'); } }, instances: { 'proxmox-ve': PVE } });
  const a = await generateReport(ctx, INST, { template: mini(), period: { periodDays: 1 }, persist: false, actor: { id: 'u', role: 'admin', allowedModules: '*' } });
  assert.equal(a.resolvedData.t.status, 'unavailable');
  assert.ok(!JSON.stringify(a).includes('secret-token-123'), 'aucun message brut dans l\'archive');
  const dead = fakeCtx({});
  const t = { ...preset(0), sections: [{ id: 't', type: 'module-table', config: { sourceId: 'proxmox-guests', columns: ['name'] } }] };
  const saved = await (await import('../../../modules-pro/report-builder/backend/store.js')).saveTemplate(dead, 'inst1', validateTemplate(t));
  await assert.rejects(generateReport(dead, INST, { templateId: saved.id, period: { periodDays: 1 } }), { code: 'all_sources_unavailable' });
  assert.equal(dead.cols.get('archives')?.rows.length ?? 0, 0);
});

test('moteur : RBAC allowedModules → source refusée, jamais appelée', async () => {
  const ctx = fakeCtx({ tools: okTools, instances: { 'proxmox-ve': PVE } });
  const a = await generateReport(ctx, INST, { template: mini(), period: { periodDays: 1 }, persist: false, actor: { id: 'v', role: 'viewer', allowedModules: ['backup-monitor'] } });
  assert.equal(a.resolvedData.t.status, 'unavailable');
  assert.ok(!ctx.calls.some((c) => c.name === 'proxmox_ve_list_guests'));
  assert.deepEqual(modulesOf(validateTemplate(mini())).sort(), ['backup-monitor', 'proxmox-ve']);
  assert.equal(canReadFor({ role: 'admin', allowedModules: [] })('x'), true);
  assert.equal(canSeeArchive({ role: 'viewer', allowedModules: ['proxmox-ve'] }, { modulesUsed: ['proxmox-ve', 'backup-monitor'] }), false);
  assert.equal(canSeeArchive({ role: 'viewer', allowedModules: '*' }, { modulesUsed: ['a'] }), true);
});

test('synthèse IA : via Co-Pilote en lecture seule, échec silencieux', async () => {
  const withAi = fakeCtx({ tools: { ...okTools, ologicos_copilot_ask_diagnostic: () => ({ report: 'Résumé **IA**' }) }, instances: { 'proxmox-ve': PVE, 'ologicos-copilot': [{ instanceId: 'c1', enabled: true }] } });
  const t = { ...mini(), sections: [{ id: 's', type: 'executive-summary', config: { markdown: '', ai: true } }, ...mini().sections.slice(0, 2)] };
  const a = await generateReport(withAi, INST, { template: t, period: { periodDays: 1 }, includeAi: true, persist: false });
  assert.equal(a.aiSummaryText, 'Résumé **IA**');
  assert.ok(withAi.calls.filter((c) => c.name.startsWith('ologicos_copilot')).every((c) => c.o.readOnly));
  const noAi = fakeCtx({ tools: okTools, instances: { 'proxmox-ve': PVE } });
  assert.equal((await generateReport(noAi, INST, { template: t, period: { periodDays: 1 }, includeAi: true, persist: false })).aiSummaryText, null);
});

test('tick : génération planifiée idempotente par créneau', async () => {
  const ctx = fakeCtx({ tools: okTools, instances: { 'proxmox-ve': PVE } });
  const store = await import('../../../modules-pro/report-builder/backend/store.js');
  await store.saveTemplate(ctx, 'inst1', validateTemplate({ ...mini(), schedule: { enabled: true, frequency: 'daily', hour: 0 } }));
  assert.equal((await jobs.tick(INST, ctx)).generated, 1);
  assert.equal((await jobs.tick(INST, ctx)).generated, 0);
  assert.equal(ctx.cols.get('archives').rows[0].trigger, 'schedule');
  ctx.cols.get('archives').rows[0].generatedAt = new Date(Date.now() - 400 * 86_400_000);
  assert.equal((await jobs.prune({ ...INST, config: { retentionDays: 30 } }, ctx)).pruned, 1);
});

async function sample() {
  const ctx = fakeCtx({ tools: okTools, instances: { 'proxmox-ve': PVE } });
  const t = { ...mini(), sections: [...mini().sections, { id: 'n', type: 'text-notes', config: { markdown: 'Note <script>alert(1)</script> **gras**\n- a|b' } }] };
  return { archive: { ...(await generateReport(ctx, INST, { template: t, period: { periodDays: 7 }, persist: false })), id: 'arch1', generatedBy: 'admin' } };
}

test('exports : HTML autonome et échappé, Markdown GFM, PDF valide (A4/Letter)', async () => {
  const { archive } = await sample();
  const html = exportArchive(archive, 'html', { lang: 'fr' });
  assert.match(html.body, /^<!DOCTYPE html>/);
  assert.ok(!/<script|https?:\/\/|<link|@import|\bsrc="http/i.test(html.body), 'aucune ressource externe ni script');
  assert.match(html.body, /Source temporairement indisponible/);
  assert.match(html.body, /@media print/);
  assert.match(html.name, /^[a-z0-9-]+-\d{4}-\d{2}-\d{2}\.html$/);
  const md = exportArchive(archive, 'md', { lang: 'en' });
  assert.match(md.body, /\| --- \| --- \|/);
  assert.match(md.body, /Source temporarily unavailable/);
  assert.ok(!md.body.includes('<script'));
  const pdf = async (format) => { const r = exportArchive({ ...archive, templateSnapshot: { ...archive.templateSnapshot, branding: { ...archive.templateSnapshot.branding, format } } }, 'pdf'); const ch = []; await new Promise((res, rej) => { r.body.on('data', (c) => ch.push(c)); r.body.on('end', res); r.body.on('error', rej); }); return Buffer.concat(ch); };
  const a4 = await pdf('A4'); const letter = await pdf('Letter');
  assert.equal(a4.subarray(0, 5).toString(), '%PDF-');
  assert.match(a4.toString('latin1'), /\/MediaBox \[0 0 595\.28 841\.89\]/);
  assert.match(letter.toString('latin1'), /\/MediaBox \[0 0 612 792\]/);
});

test('immutabilité : une archive se rend à l\'identique quel que soit l\'état courant', async () => {
  const { archive } = await sample();
  const before = JSON.stringify(buildDocument(archive, { lang: 'fr' }));
  const snap = structuredClone(SOURCES.map((s) => s.id));
  const saved = { label: SOURCES[0].label, columns: SOURCES[0].columns };
  SOURCES[0].label = { fr: 'CHANGÉ', en: 'CHANGED' }; SOURCES[0].columns = [];
  try { assert.equal(JSON.stringify(buildDocument(archive, { lang: 'fr' })), before); } finally { Object.assign(SOURCES[0], saved); }
  assert.ok(snap.length > 0);
});

test('markdown utilisateur : sous-ensemble sûr (pas de HTML, liens neutralisés)', () => {
  const out = parseMarkdown('# T\n**b** [x](javascript:alert(1))\n- i1\n- i2');
  assert.equal(out[0].t, 'h');
  assert.ok(!JSON.stringify(out).includes('javascript'));
  assert.equal(out[2].items.length, 2);
});

test('logo personnalisé : signature, taille et SVG assaini', () => {
  const png = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]).toString('base64')}`;
  assert.equal(validateLogo(png), png);
  const svg = (s) => `data:image/svg+xml;base64,${Buffer.from(s).toString('base64')}`;
  assert.ok(validateLogo(svg('<svg xmlns="x"><circle r="1"/></svg>')));
  for (const bad of ['<svg><script>1</script></svg>', '<svg onload="x()"></svg>', '<svg><image href="http://e/x.png"/></svg>', 'pas un svg']) assert.throws(() => validateLogo(svg(bad)), { code: 'invalid_logo' }, bad);
  assert.throws(() => validateLogo('data:image/png;base64,AAAA'), { code: 'invalid_logo' });
  assert.throws(() => validateLogo('https://x/y.png'), { code: 'invalid_logo' });
  assert.throws(() => validateLogo(`data:image/png;base64,${Buffer.alloc(101 * 1024).toString('base64')}`), { code: 'invalid_logo' });
});

test('chemins de métriques : AST sans interpolation', () => {
  assert.equal(parsePath('nodes[pve1].cpu').length, 2);
  for (const bad of ['', '$where', 'a.__proto__', 'a[', 'a[b]', '../x']) assert.throws(() => parsePath(bad), { code: 'invalid_path' }, bad);
  assert.ok(JSON.stringify(toExpr('nodes[pve1].cpu')).includes('$getField'));
  const p = buildPipeline({ instanceId: 'i', metricPath: 'totals.cpu', aggregation: 'avg' }, { timeField: 'ts', from: 0, to: 1000, bucketMs: 3_600_000 });
  assert.equal(p[0].$match.instanceId, 'i');
});

test('KPI : count / avg / ratio', () => {
  const rows = [{ status: 'running', cpuPct: 10 }, { status: 'running', cpuPct: 30 }, { status: 'stopped' }];
  const s = SOURCES.find((x) => x.id === 'proxmox-guests');
  assert.equal(evalKpi(s.kpis.guestsRunning, [], rows), 2);
  assert.equal(evalKpi(s.kpis.avgCpu, [], rows), 20);
  assert.equal(evalKpi(SOURCES.find((x) => x.id === 'backup-noncompliant').kpis.compliancePct, [{ summary: { protected: 3, total: 4 } }], []), 75);
  assert.equal(evalKpi(s.kpis.avgCpu, [], []), null);
  assert.equal(settingsOf({ config: { retentionDays: 5 } }).retentionDays, 30);
});

test('manifeste : valide contre module.schema.json, outils MCP annotés, i18n FR/EN en parité', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'module.json'), 'utf8'));
  const schema = JSON.parse(fs.readFileSync(path.resolve(ROOT, '../../core/shared/schemas/module.schema.json'), 'utf8'));
  const ajv = new Ajv({ allErrors: true, strict: false });
  const validate = ajv.compile(schema);
  assert.ok(validate(manifest), JSON.stringify(validate.errors));
  for (const t of manifest.mcp.tools) {
    assert.match(t.name, /^report_builder_/);
    assert.ok(t.readOnly === true || typeof t.destructive === 'boolean', t.name); // destructive explicite (create_template = true : approbation humaine)
    assert.ok(!('dangerous' in t));
  }
  const flat = (o, p = '') => Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? flat(v, `${p}${k}.`) : [`${p}${k}`]));
  const fr = flat(JSON.parse(fs.readFileSync(path.join(ROOT, 'locales/fr.json'), 'utf8'))).sort();
  const en = flat(JSON.parse(fs.readFileSync(path.join(ROOT, 'locales/en.json'), 'utf8'))).sort();
  assert.deepEqual(fr, en);
});

test('aucune couleur hexadécimale en dur dans le module', () => {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'node_modules' ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]));
  for (const f of walk(ROOT).filter((x) => /\.(js|ts|tsx|css|json)$/.test(x) && !x.endsWith('package.json'))) {
    const s = fs.readFileSync(f, 'utf8');
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(s.replace(/&#\d+;|href="#|#s-|`#\$|'#'|"#"|\/#/g, '')), `hex dans ${path.relative(ROOT, f)}`);
  }
});

test('livraison : stockage + courriel + notification via ctx.integrations, best-effort, consignée dans l\'archive', async () => {
  const ctx = fakeCtx({ tools: okTools, instances: { 'proxmox-ve': PVE } });
  const sent = { storage: [], email: [], notify: [] };
  ctx.integrations = {
    storage: { upload: async (o) => { if (o.instanceId === 'down') throw Object.assign(new Error('x'), { code: 'CONNECT' }); sent.storage.push(o); return { path: `${o.path}/${o.filename}` }; } },
    email: { send: async (o) => { sent.email.push(o); return { ok: true }; } },
    notify: async (o) => { sent.notify.push(o); return o.instanceId === 'bad' ? { ok: false, code: 'DISABLED' } : { ok: true }; },
  };
  const t = { ...mini(), delivery: { format: 'html', storage: ['drive-a', 'down'], email: { instanceId: 'smtp-1', to: ['a@x.io'] }, notify: ['bad'] } };
  const store = await import('../../../modules-pro/report-builder/backend/store.js');
  const saved = await store.saveTemplate(ctx, 'inst1', validateTemplate(t));
  assert.equal(saved.delivery.format, 'html');
  const a = await generateReport(ctx, INST, { templateId: saved.id, period: { periodDays: 7 }, delivery: saved.delivery });
  const byKind = Object.fromEntries(a.deliveries.map((d) => [`${d.kind}:${d.instanceId}`, d]));
  assert.equal(byKind['storage:drive-a'].ok, true);
  assert.equal(byKind['storage:down'].code, 'CONNECT');
  assert.equal(byKind['email:smtp-1'].ok, true);
  assert.equal(byKind['notify:bad'].code, 'DISABLED');
  assert.match(sent.storage[0].path, /^reports\/.+\/\d{4}\/\d{2}$/);
  assert.match(sent.storage[0].filename, /\.html$/); assert.ok(Buffer.isBuffer(sent.storage[0].bufferOrStream));
  assert.equal(sent.email[0].attachments[0].contentType, 'text/html');
  assert.equal(ctx.cols.get('archives').rows[0].deliveries.length, 4); // consigné
  assert.ok(ctx.emitted.some((e) => e.type === 'report-builder.delivery_failed' && e.payload.failed === 2));
  // sans delivery : aucun appel
  sent.storage.length = 0;
  const b = await generateReport(ctx, INST, { templateId: saved.id, period: { periodDays: 7 } });
  assert.equal(b.deliveries, undefined); assert.equal(sent.storage.length, 0);
  assert.throws(() => validateTemplate({ ...mini(), delivery: { storage: ['../x'] } }), { code: 'invalid_input' });
  assert.throws(() => validateTemplate({ ...mini(), delivery: { email: { to: ['pas-un-mail'] } } }), { code: 'invalid_input' });
});

// ── Impression de rapports sur une imprimante du module `printers` (livraison `delivery.print`) ─────────────
test('delivery.print : validation (copies 1–10, couleur, id) et normalisation', () => {
  const v = validateTemplate({ ...mini(), delivery: { print: { printerInstanceId: 'prn-1' } } }).delivery;
  assert.deepEqual(v.print, { printerInstanceId: 'prn-1', copies: 1, duplex: true, colorMode: 'auto' });
  assert.equal(v.storage.length, 0);
  for (const bad of [{ printerInstanceId: '../x' }, { printerInstanceId: 'prn-1', copies: 11 }, { printerInstanceId: 'prn-1', copies: 0 }, { printerInstanceId: 'prn-1', duplex: 'oui' }, { printerInstanceId: 'prn-1', colorMode: 'rgb' }, { printerInstanceId: 'prn-1', extra: 1 }, {}]) {
    assert.throws(() => validateTemplate({ ...mini(), delivery: { print: bad } }), { code: 'invalid_input' }, JSON.stringify(bad));
  }
});

test('livraison avec impression : PDF envoyé à printers_submit_document, sans bloquer (ni être bloquée par) les autres canaux', async () => {
  const submitted = [];
  const tools = { ...okTools, printers_submit_document: async (a) => { submitted.push(a); return a.instanceId === 'prn-blocked' ? { ok: false, code: 'PRINTER_BLOCKED' } : { ok: true, ippJobId: 9 }; } };
  const ctx = fakeCtx({ tools, instances: { 'proxmox-ve': PVE } });
  ctx.integrations = { storage: { upload: async () => { throw Object.assign(new Error('x'), { code: 'CONNECT' }); } }, email: { send: async () => ({ ok: true }) }, notify: async () => ({ ok: true }) };
  const store = await import('../../../modules-pro/report-builder/backend/store.js');
  const saved = await store.saveTemplate(ctx, 'inst1', validateTemplate({ ...mini(), delivery: { format: 'html', storage: ['down'], print: { printerInstanceId: 'prn-1', copies: 2, duplex: false, colorMode: 'monochrome' } } }));
  const a = await generateReport(ctx, INST, { templateId: saved.id, period: { periodDays: 7 }, delivery: saved.delivery });
  const by = Object.fromEntries(a.deliveries.map((d) => [d.kind, d]));
  assert.equal(by.storage.ok, false); assert.equal(by.print.ok, true); assert.equal(by.print.instanceId, 'prn-1');
  const call = ctx.calls.find((c) => c.name === 'printers_submit_document');
  assert.deepEqual(call.o.modules, ['printers']); assert.equal(call.o.readOnly, false);
  assert.deepEqual([call.args.instanceId, call.args.copies, call.args.duplex, call.args.colorMode, call.args.source], ['prn-1', 2, false, 'monochrome', 'report']);
  assert.ok(Buffer.from(call.args.pdfBase64, 'base64').subarray(0, 5).toString() === '%PDF-', 'toujours en PDF, même si le modèle livre en html');
  assert.ok(call.args.jobName.length <= 100);
  // imprimante bloquée : échec consigné, rapport conservé, événement d'échec
  const s2 = await store.saveTemplate(ctx, 'inst1', validateTemplate({ ...mini(), delivery: { print: { printerInstanceId: 'prn-blocked' } } }));
  const b = await generateReport(ctx, INST, { templateId: s2.id, period: { periodDays: 7 }, delivery: s2.delivery });
  assert.deepEqual([b.deliveries[0].ok, b.deliveries[0].code], [false, 'PRINTER_BLOCKED']);
  assert.ok(ctx.cols.get('archives').rows.some((r) => r.id === b.id));
  assert.ok(ctx.emitted.some((e) => e.type === 'report-builder.delivery_failed'));
  // module printers absent
  const bare = fakeCtx({ tools: okTools, instances: { 'proxmox-ve': PVE } });
  const s3 = await store.saveTemplate(bare, 'inst1', validateTemplate({ ...mini(), delivery: { print: { printerInstanceId: 'prn-1' } } }));
  const c = await generateReport(bare, INST, { templateId: s3.id, period: { periodDays: 7 }, delivery: s3.delivery });
  assert.equal(c.deliveries[0].code, 'PRINTERS_UNAVAILABLE');
});

test('imprimantes disponibles : actives, printEnabled, statut live (Prête / Hors ligne)', async () => {
  const { listPrinters } = await import('../../../modules-pro/report-builder/backend/printers.js');
  const tools = { printers_get_status: async () => ({ printers: [{ instanceId: 'a1', status: 'ok', state: 'ready', location: 'Secrétariat', printEnabled: true }, { instanceId: 'b2', status: 'down', state: 'offline', printEnabled: true }, { instanceId: 'c3', status: 'ok', state: 'ready', printEnabled: false }] }) };
  const ctx = fakeCtx({ tools, instances: { printers: [{ instanceId: 'a1', name: 'Imp secrétariat', enabled: true }, { instanceId: 'b2', name: 'Imp compta', enabled: true }, { instanceId: 'c3', name: 'Imp privée', enabled: true }, { instanceId: 'd4', name: 'Off', enabled: false }] } });
  const l = await listPrinters(ctx);
  assert.deepEqual(l.map((p) => [p.instanceId, p.state, p.ready]), [['a1', 'ready', true], ['b2', 'offline', false]]);
  assert.equal(l[0].location, 'Secrétariat');
  assert.deepEqual(await listPrinters({}), []);
});

test('report_builder_print_archive : archive existante, un seul des deux identifiants exigé, journal sur l\'archive', async () => {
  const mcp = await import('../../../modules-pro/report-builder/backend/mcp.js');
  const tools = { ...okTools, printers_submit_document: async () => ({ ok: true }) };
  const ctx = fakeCtx({ tools, instances: { 'proxmox-ve': PVE } });
  ctx.instance = INST;
  const store = await import('../../../modules-pro/report-builder/backend/store.js');
  const saved = await store.saveTemplate(ctx, 'inst1', validateTemplate(mini()));
  const g = await generateReport(ctx, INST, { templateId: saved.id, period: { periodDays: 7 } });
  const r = await mcp.printArchiveTool({ archiveId: g.id, printerInstanceId: 'prn-1', copies: 3 }, ctx);
  assert.deepEqual([r.ok, r.archiveId], [true, g.id]);
  assert.equal(ctx.calls.find((c) => c.name === 'printers_submit_document').args.copies, 3);
  assert.equal((await store.getArchive(ctx, 'inst1', g.id)).deliveries.at(-1).kind, 'print');
  await assert.rejects(mcp.printArchiveTool({ printerInstanceId: 'prn-1' }, ctx), { code: 'invalid_input' });
  await assert.rejects(mcp.printArchiveTool({ archiveId: 'x', templateId: 'y', printerInstanceId: 'prn-1' }, ctx), { code: 'invalid_input' });
  await assert.rejects(mcp.printArchiveTool({ archiveId: 'nope', printerInstanceId: 'prn-1' }, ctx), { code: 'not_found' });
  const viaTpl = await mcp.printArchiveTool({ templateId: saved.id, printerInstanceId: 'prn-1' }, ctx);
  assert.equal(viaTpl.ok, true); assert.notEqual(viaTpl.archiveId, g.id);
});

test('sources Cloudflare / Web Server : outils existants et readOnly dans leur manifeste', async () => {
  const { readFileSync } = await import('node:fs');
  for (const mod of ['cloudflare', 'web-server']) {
    const manifest = JSON.parse(readFileSync(moduleUrl(mod, 'module.json'), 'utf8'));
    const tools = new Map(manifest.mcp.tools.map((t) => [t.name, t]));
    const sources = SOURCES.filter((s) => s.moduleId === mod);
    assert.ok(sources.length >= 4);
    for (const s of sources) assert.equal(tools.get(s.tool)?.readOnly, true, `${s.id} → ${s.tool}`);
  }
});
