// Centre d'incidents : classification pure, moteur (dédup, rétablissement, corrélation, maintenance, escalade) avec ctx simulé.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { classify, parseName, fingerprintOf } from '../../../modules/incident-center/backend/classify.js';
import { activeWindow, findActive, validateMaintenance, nextStart } from '../../../modules/incident-center/backend/maintenance.js';
import { validatePolicy, normalizePolicy, pickPolicy, nextStep } from '../../../modules/incident-center/backend/escalation.js';
import { pickParent } from '../../../modules/incident-center/backend/correlate.js';
import { createStore } from '../../../modules/incident-center/backend/store.js';
import { createEngine } from '../../../modules/incident-center/backend/engine.js';
import { normalizePayload, redact, metricState } from '../../../modules/incident-center/backend/normalize.js';
import { parseTriage } from '../../../modules/incident-center/backend/forensics.js';
import * as mcp from '../../../modules/incident-center/backend/mcp.js';
import { needs, hasModule, moduleUrl } from './test-module-paths.js';

// network-topology est d'une édition optionnelle : import seulement s'il est présent.
const { dependencies } = hasModule('network-topology') ? await import(moduleUrl('network-topology', 'backend/graph.js')) : {};
const MODULES = fileURLToPath(new URL('../../../modules', import.meta.url));
const ev = (type, payload = {}, extra = {}) => ({ type, payload, severity: 'warning', moduleId: type.split('.')[0], instanceId: 'i1', ...extra });

// ── Classification ──────────────────────────────────────────────────────────────────────────────────────
test('classify : alertes, rétablissements, stems appariés', () => {
  assert.deepEqual(parseName('down'), { kind: 'alert', stem: 'status', state: 'down' });
  assert.deepEqual(parseName('recovered'), { kind: 'recovery', stem: 'status', state: 'recovered' });
  assert.equal(parseName('storage-high-usage').stem, 'storage');
  assert.equal(parseName('storage-recovered').stem, 'storage');
  assert.equal(parseName('blocking').stem, 'blocking');
  assert.equal(parseName('blocking-cleared').stem, 'blocking');
  assert.equal(parseName('connection_restored').stem, 'connection');
  assert.equal(parseName('cache-low-hit-ratio').stem, 'cache');
  assert.equal(parseName('slow-op'), null);
  const down = classify(ev('ping-monitor.down', { host: 'srv1' }));
  assert.deepEqual([down.kind, down.severity, down.ruleKey, down.entityId], ['alert', 'critical', 'status', 'srv1']);
  assert.equal(classify(ev('mysql-manager.connections-high')).severity, 'warning');
  assert.equal(classify(ev('x.disk-high', {}, { severity: 'error' })).severity, 'critical');
  assert.equal(classify(ev('ping-monitor.recovered', {}, { severity: 'info' })).kind, 'recovery');
  assert.equal(classify(ev('x.something', {}, { severity: 'info' })).kind, 'ignore');
  assert.equal(classify(ev('x.slow-op')).kind, 'alert'); // warning non reconnu : ingéré en générique
  assert.equal(classify(ev('incident-center.opened')).kind, 'ignore');
  assert.equal(classify(ev('automation-engine.action')).kind, 'ignore');
  assert.equal(classify(ev('core.mcp.denied')).kind, 'ignore');
  assert.equal(classify(ev('core.job.failed', { id: 'j' }, { moduleId: null })).ruleKey, 'job');
  assert.equal(classify(ev('core.job.recovered', { id: 'j' }, { moduleId: null })).kind, 'recovery');
  assert.equal(fingerprintOf('m', 'i', 'status', '-'), 'm:i:status:-');
});

test('classify : chaque alerte déclarée dans un module.json a un rétablissement apparié (ou est tolérée)', () => {
  // Alertes sans événement de rétablissement dédié (`noRecovery` : les avertissements expirent seuls, les critiques restent
  // jusqu'à action de l'opérateur) — liste figée pour détecter toute dérive des modules.
  const TOLERATED = new Set(['app-catalog|deploy', 'network-devices|tunnel', 'network-devices|wan', 'opnsense|acme-cert', 'opnsense|acme-renewal', 'report-builder|status', 'report-builder|delivery', 'truenas|disk', 'truenas|replication', 'backup-monitor|job', 'proxmox-ve|task', 'printers|print-job', 'ftp-server|cert', 'home-assistant|update', 'docker-manager|prune']);
  const missing = [];
  for (const dir of readdirSync(MODULES)) {
    const f = path.join(MODULES, dir, 'module.json');
    if (dir.startsWith('_') || !existsSync(f)) continue;
    const events = JSON.parse(readFileSync(f, 'utf8')).events ?? [];
    // Sévérité `info` : seuls les événements portant un mot-clé d'alerte comptent (l'ingestion générique ne concerne que les `warning`+ réels).
    const cls = events.map((type) => ({ type, c: classify({ type, severity: 'info', payload: {} }) }));
    const recov = new Set(cls.filter((x) => x.c.kind === 'recovery').map((x) => x.c.ruleKey));
    for (const { type, c } of cls) if (c.kind === 'alert' && !recov.has(c.ruleKey) && !TOLERATED.has(`${dir}|${c.ruleKey}`)) missing.push(type);
  }
  assert.deepEqual(missing, [], `alertes sans rétablissement apparié : ${missing.join(', ')}`);
});

// ── Maintenance ─────────────────────────────────────────────────────────────────────────────────────────
test('maintenance : ponctuelle, récurrente (passant minuit), ciblage le plus précis', () => {
  const once = { kind: 'once', start: '2026-01-05T10:00:00Z', end: '2026-01-05T12:00:00Z', target: { moduleId: 'proxmox-ve' } };
  assert.ok(activeWindow(once, Date.parse('2026-01-05T11:00:00Z')) && !activeWindow(once, Date.parse('2026-01-05T12:00:00Z')));
  const rec = { kind: 'recurring', recurrence: { daysOfWeek: [1], startTime: '23:00', durationMin: 120 } };
  const monday = new Date(2026, 0, 5, 23, 30); const tuesday = new Date(2026, 0, 6, 0, 30); const tue2 = new Date(2026, 0, 6, 1, 30);
  assert.ok(activeWindow(rec, +monday) && activeWindow(rec, +tuesday) && !activeWindow(rec, +tue2));
  assert.ok(nextStart(rec, +tue2) > +tue2);
  const wide = { _id: 'a', kind: 'once', start: once.start, end: once.end, target: { moduleId: 'proxmox-ve' } };
  const narrow = { _id: 'b', kind: 'once', start: once.start, end: once.end, target: { moduleId: 'proxmox-ve', instanceId: 'i1' } };
  const now = Date.parse('2026-01-05T11:00:00Z');
  assert.equal(findActive([wide, narrow], { moduleId: 'proxmox-ve', instanceId: 'i1', entityId: '-' }, now)._id, 'b');
  assert.equal(findActive([wide, narrow], { moduleId: 'proxmox-ve', instanceId: 'i2', entityId: '-' }, now)._id, 'a');
  assert.equal(findActive([wide, narrow], { moduleId: 'opnsense', instanceId: 'i1', entityId: '-' }, now), null);
  assert.deepEqual(validateMaintenance({ name: 'x', kind: 'once', start: 'nope', end: 'nope' }), ['window: invalid']);
  assert.ok(validateMaintenance({ name: 'x', kind: 'recurring', recurrence: { daysOfWeek: [9], startTime: '25:00', durationMin: 0 } }).length === 3);
});

// ── Politiques ──────────────────────────────────────────────────────────────────────────────────────────
test('politiques : validation, sélection, paliers critiques seulement', () => {
  const p = { name: 'NOC', match: { minSeverity: 'warning' }, steps: [
    { afterMin: 20, channel: 'notification', integrationId: 'sms', onlySeverity: 'critical' },
    { afterMin: 0, channel: 'notification', integrationId: 'discord' },
    { afterMin: 10, channel: 'email', integrationId: 'smtp', to: 'a@b.fr, c@d.fr' }] };
  assert.deepEqual(validatePolicy(p), []);
  assert.ok(validatePolicy({ ...p, steps: [{ afterMin: -1, channel: 'sms', integrationId: '', to: 'pas-un-mail' }] }).length >= 3);
  const n = { ...normalizePolicy(p), _id: 'p1' };
  assert.deepEqual(n.steps.map((s) => s.afterMin), [0, 10, 20]);
  const inc = (severity) => ({ severity, sourceModule: 'm', sourceInstanceId: 'i', firstSeenAt: new Date(0) });
  assert.equal(pickPolicy([n], inc('warning'))._id, 'p1');
  assert.equal(pickPolicy([{ ...n, match: { minSeverity: 'critical' } }], inc('warning')), null);
  assert.equal(pickPolicy([{ ...n, match: { modules: ['x'], minSeverity: 'warning' } }], inc('warning')), null);
  assert.equal(nextStep(n, inc('warning'), 2), null); // palier 20 min réservé aux critiques
  assert.equal(nextStep(n, inc('critical'), 2).at, 20 * 60_000);
});

// ── Corrélation ─────────────────────────────────────────────────────────────────────────────────────────
test('pickParent : fenêtre, sévérité critique, remontée à la racine, indices nom/IP', () => {
  const t0 = new Date('2026-01-01T00:00:00Z');
  const parent = { _id: 'P', severity: 'critical', status: 'open', sourceModule: 'proxmox-ve', sourceInstanceId: 'px', sourceHints: [], firstSeenAt: t0 };
  const child = (s) => ({ _id: 'C', severity: 'warning', firstSeenAt: new Date(+t0 + s * 1000) });
  const up = [{ key: 'ip:10.0.0.2', name: 'r730', ips: ['10.0.0.2'], sources: [{ moduleId: 'proxmox-ve', instanceId: 'px' }] }];
  assert.equal(pickParent(child(30), up, [parent])._id, 'P');
  assert.equal(pickParent(child(61), up, [parent]), null);
  assert.equal(pickParent(child(-10), up, [parent])._id, 'P'); // enfant reçu juste avant le parent
  assert.equal(pickParent(child(-40), up, [parent]), null);
  assert.equal(pickParent(child(5), up, [{ ...parent, severity: 'warning' }]), null);
  assert.equal(pickParent(child(5), [], [parent]), null);
  const byHint = { ...parent, sourceModule: 'ping-monitor', sourceInstanceId: 'pm', sourceHints: ['10.0.0.2'] };
  assert.equal(pickParent(child(5), up, [byHint])._id, 'P');
  const root = { ...parent, _id: 'R' }; const mid = { ...parent, _id: 'M', parentIncidentId: 'R', sourceInstanceId: 'zz', sourceHints: ['r730'] };
  assert.equal(pickParent(child(5), up, [mid, root])._id, 'R');
});

test('topologie : dependencies() résout par indice puis par source, chaîne hyperviseur + chemin', needs('network-topology'), () => {
  const n = (key, name, role, extra = {}) => ({ key, name, role, ips: [], macs: [], sources: [], status: 'up', level: null, parent: null, ...extra });
  const graph = {
    nodes: [n('gw', 'opnsense', 'gateway', { sources: [{ moduleId: 'opnsense', instanceId: 'o1' }], ips: ['10.0.0.1'] }), n('sw', 'core-sw', 'switch', { ips: ['10.0.0.2'], sources: [{ moduleId: 'network-devices', instanceId: 'n1' }] }),
      n('host', 'r730', 'server', { ips: ['10.0.0.3'], sources: [{ moduleId: 'proxmox-ve', instanceId: 'px' }], level: 2 }), n('vm', 'vm1', 'vm', { ips: ['10.0.0.9'], parent: 'host', sources: [{ moduleId: 'proxmox-ve', instanceId: 'px' }], level: 3 })],
    edges: [{ a: { node: 'gw' }, b: { node: 'sw' }, confidence: 'high', status: 'up', kind: 'trunk', vlans: [] }, { a: { node: 'sw' }, b: { node: 'host' }, confidence: 'high', status: 'up', kind: 'trunk', vlans: [] }, { a: { node: 'host' }, b: { node: 'vm' }, confidence: 'high', status: 'up', kind: 'virtual', vlans: [] }],
    anomalies: [],
  };
  const r = dependencies(graph, { hints: ['10.0.0.9'] });
  assert.equal(r.node.key, 'vm');
  assert.deepEqual(r.upstream.map((u) => u.key), ['host', 'sw', 'gw']);
  assert.equal(dependencies(graph, { moduleId: 'proxmox-ve', instanceId: 'px' }).node.key, 'host'); // préfère le nœud physique
  assert.equal(dependencies(graph, { moduleId: 'zz' }).error, 'NODE_NOT_FOUND');
});

// ── Moteur ──────────────────────────────────────────────────────────────────────────────────────────────
function fakeDb() {
  const cols = new Map();
  const cmp = (v, q) => (q && typeof q === 'object' && !(q instanceof Date) ? ('$gte' in q ? v >= q.$gte : true) && ('$lt' in q ? v < q.$lt : true) : v === q);
  const match = (d, f) => Object.entries(f).every(([k, q]) => cmp(d[k], q));
  const make = () => {
    const rows = [];
    return {
      rows, createIndex: async () => 'ok',
      find: (f = {}, o = {}) => {
        let r = rows.filter((d) => match(d, f));
        const [[sk, sd] = []] = Object.entries(o.sort ?? {});
        if (sk) r = [...r].sort((a, b) => (a[sk] > b[sk] ? 1 : a[sk] < b[sk] ? -1 : 0) * sd);
        if (o.limit) r = r.slice(0, o.limit);
        return { toArray: async () => r.map((x) => structuredClone(x)) };
      },
      findOne: async (f) => { const r = rows.find((d) => match(d, f)); return r ? structuredClone(r) : null; },
      deleteMany: async (f) => { for (let i = rows.length - 1; i >= 0; i--) if (match(rows[i], f)) rows.splice(i, 1); return {}; },
      updateOne: async (f, u, o = {}) => {
        let d = rows.find((x) => match(x, f));
        if (!d) { if (!o.upsert) return {}; d = { ...f }; rows.push(d); }
        Object.assign(d, structuredClone(u.$set ?? {}));
        return {};
      },
    };
  };
  return { collection: (n) => { if (!cols.has(n)) cols.set(n, make()); return cols.get(n); } };
}

/** ctx simulé : horloge pilotable, hub d'intégrations enregistreur, topologie injectable. */
function setup({ upstream = [], instances = [] } = {}) {
  const clock = { t: Date.parse('2026-01-05T10:00:00Z') };
  const sent = []; const emitted = []; const listeners = [];
  const ctx = {
    db: fakeDb(), logger: { warn() {}, error() {} },
    events: { emit: (type, payload) => { emitted.push({ type, payload }); }, onAny: (fn) => { listeners.push(fn); return () => {}; } },
    catalog: { listEvents: () => [{ moduleId: 'ping-monitor', type: 'ping-monitor.down' }, { moduleId: 'ping-monitor', type: 'ping-monitor.recovered' }, { moduleId: 'proxmox-ve', type: 'proxmox-ve.down' }, { moduleId: 'proxmox-ve', type: 'proxmox-ve.recovered' }, { moduleId: 'x', type: 'x.slow-op' }] },
    integrations: {
      notify: async (a) => { sent.push({ ch: 'notify', ...a }); return { ok: a.instanceId !== 'broken', code: a.instanceId === 'broken' ? 'FAILED' : undefined }; },
      email: { send: async (a) => { sent.push({ ch: 'email', ...a }); return { ok: true }; } },
    },
    mcp: { callTool: async (name) => {
      if (name === 'ologicos_list_instances') return { found: true, isError: false, value: [{ moduleId: 'network-topology', instanceId: 'topo', name: 'Topo', enabled: true }, ...instances] };
      if (name === 'network_topology_get_dependencies') return { found: true, isError: false, value: { upstream } };
      return { found: false };
    } },
  };
  const store = createStore(ctx);
  const engine = createEngine(ctx, store, { now: () => clock.t });
  const fire = async (e) => { engine.handleEvent(e); await engine.idle(); };
  const advance = async (ms) => { clock.t += ms; await engine.tick(); await engine.idle(); };
  return { ctx, store, engine, sent, emitted, clock, fire, advance, listeners };
}
const policy = (extra = {}) => ({ _id: 'pol', name: 'NOC', enabled: true, priority: 1, lang: 'fr', notifyOnResolve: true, match: { modules: [], instanceIds: [], minSeverity: 'warning' }, steps: [
  { afterMin: 0, channel: 'notification', integrationId: 'discord' }, { afterMin: 10, channel: 'email', integrationId: 'smtp' }, { afterMin: 20, channel: 'notification', integrationId: 'sms', onlySeverity: 'critical' }], ...extra });

test('moteur : dédup par fingerprint, compteur, rétablissement automatique', async () => {
  const s = setup();
  await s.fire(ev('ping-monitor.down', { host: 'srv1' }));
  await s.fire(ev('ping-monitor.down', { host: 'srv1' }));
  await s.fire(ev('ping-monitor.down', { host: 'srv2' }));
  const list = await s.engine.list();
  assert.equal(list.length, 2);
  assert.equal(list.find((i) => i.sourceEntityId === 'srv1').occurrenceCount, 2);
  assert.equal(list[0].severity, 'critical');
  await s.fire(ev('ping-monitor.recovered', { host: 'srv1' }, { severity: 'info' }));
  assert.equal((await s.engine.list()).length, 1);
  const resolved = await s.store.listResolved();
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].timeline.at(-1).how, 'auto_resolved');
  // Rétablissement sans entité : résout les incidents restants de la règle.
  await s.fire(ev('ping-monitor.recovered', {}, { severity: 'info' }));
  assert.equal((await s.engine.list()).length, 0);
  // Rechute après résolution : nouvel incident (nouvel id).
  await s.fire(ev('ping-monitor.down', { host: 'srv1' }));
  assert.equal((await s.engine.list()).length, 1);
  assert.equal(s.emitted.filter((e) => e.type === 'incident-center.opened').length, 3);
});

test('moteur : escalade T+0 / T+10 / T+20, arrêt sur Ack, échec de canal non bloquant', async () => {
  const s = setup();
  await s.store.savePolicy(policy());
  await s.fire(ev('ping-monitor.down', { host: 'srv1' }));
  await s.advance(5_000);
  assert.deepEqual(s.sent.map((m) => `${m.ch}:${m.instanceId}`), ['notify:discord']);
  assert.match(s.sent[0].title, /^\[CRITIQUE\]/);
  assert.ok(!JSON.stringify(s.sent).includes('password'));
  await s.advance(5_000); assert.equal(s.sent.length, 1); // pas de doublon
  await s.advance(10 * 60_000); assert.deepEqual(s.sent.map((m) => m.ch), ['notify', 'email']);
  await s.advance(10 * 60_000); assert.equal(s.sent.at(-1).instanceId, 'sms');
  const [inc] = await s.engine.list();
  const detail = await s.engine.detail(inc.id);
  assert.deepEqual(detail.timeline.filter((t) => t.type === 'notified' || t.type === 'escalated').map((t) => t.type), ['notified', 'escalated', 'escalated']);
  assert.equal(detail.escalating, false);

  const s2 = setup();
  await s2.store.savePolicy(policy());
  await s2.fire(ev('ping-monitor.down', { host: 'a' }));
  await s2.advance(5_000);
  const [i2] = await s2.engine.list();
  await s2.engine.acknowledge(i2.id, { by: 'op', note: 'je regarde' });
  await s2.advance(30 * 60_000);
  assert.equal(s2.sent.length, 1);
  assert.equal((await s2.engine.detail(i2.id)).status, 'acknowledged');

  const s3 = setup(); // palier critique-only ignoré pour un avertissement ; canal en échec journalisé
  await s3.store.savePolicy(policy({ steps: [{ afterMin: 0, channel: 'notification', integrationId: 'broken' }, { afterMin: 20, channel: 'notification', integrationId: 'sms', onlySeverity: 'critical' }] }));
  await s3.fire(ev('proxmox-ve.storage-high-usage', { storage: 'local' }));
  await s3.advance(5_000); await s3.advance(30 * 60_000);
  assert.equal(s3.sent.length, 1);
  const [i3] = await s3.engine.list();
  const failed = (await s3.engine.detail(i3.id)).timeline.find((t) => t.type === 'notified');
  assert.deepEqual([failed.ok, failed.code], [false, 'FAILED']);
});

test('moteur : notification de fin à la résolution si configurée', async () => {
  const s = setup();
  await s.store.savePolicy(policy());
  await s.fire(ev('ping-monitor.down', { host: 'a' }));
  await s.advance(5_000);
  await s.fire(ev('ping-monitor.recovered', { host: 'a' }, { severity: 'info' }));
  assert.equal(s.sent.length, 2);
  assert.match(s.sent[1].title, /^\[RÉTABLI\]/);
});

test('moteur : maintenance (suppression, fin de fenêtre, application aux incidents ouverts), sourdine', async () => {
  const s = setup();
  await s.store.savePolicy(policy());
  await s.engine.createMaintenance({ name: 'MAJ Proxmox', kind: 'once', start: new Date(s.clock.t - 1000).toISOString(), end: new Date(s.clock.t + 3_600_000).toISOString(), target: { moduleId: 'proxmox-ve' } });
  await s.fire(ev('proxmox-ve.down', {}, { instanceId: 'px' }));
  await s.advance(5_000);
  let [inc] = await s.engine.list();
  assert.equal(inc.status, 'suppressed'); assert.equal(s.sent.length, 0);
  await s.advance(3_600_000 + 5_000); // fin de fenêtre : l'incident non rétabli repasse ouvert et escalade
  [inc] = await s.engine.list();
  assert.equal(inc.status, 'open');
  await s.advance(5_000);
  assert.equal(s.sent.length, 1);
  // Incident déjà ouvert + nouvelle maintenance immédiate ⇒ suppression
  await s.fire(ev('ping-monitor.down', { host: 'z' }, { instanceId: 'pm' }));
  await s.engine.createMaintenance({ name: 'pm', kind: 'once', start: new Date(s.clock.t - 1000).toISOString(), end: new Date(s.clock.t + 60_000).toISOString(), target: { moduleId: 'ping-monitor', instanceId: 'pm' } });
  assert.equal((await s.engine.list({ module: 'ping-monitor' }))[0].status, 'suppressed');
  // Sourdine 1 h
  const s2 = setup();
  await s2.fire(ev('ping-monitor.down', { host: 'a' }));
  const [i] = await s2.engine.list();
  await s2.engine.snooze(i.id, { by: 'op', minutes: 60 });
  assert.equal((await s2.engine.detail(i.id)).status, 'suppressed');
  await assert.rejects(s2.engine.snooze(i.id, { by: 'op', minutes: 7 }), { message: 'invalid_request' });
  await s2.advance(61 * 60_000);
  assert.equal((await s2.engine.detail(i.id)).status, 'open');
});

test('moteur : corrélation topologique — enfant rattaché, sans escalade ; enfant avant parent ; parent résolu', async () => {
  const upstream = [{ key: 'ip:10.0.0.3', name: 'r730', ips: ['10.0.0.3'], sources: [{ moduleId: 'proxmox-ve', instanceId: 'px' }] }];
  const s = setup({ upstream });
  await s.store.savePolicy(policy());
  await s.fire(ev('proxmox-ve.down', {}, { instanceId: 'px' }));
  const parentUp = setup(); void parentUp;
  await s.fire(ev('ping-monitor.down', { host: 'vm1' }, { instanceId: 'pm' }));
  const list = await s.engine.list();
  const child = list.find((i) => i.sourceModule === 'ping-monitor');
  assert.equal(child.correlated, true);
  const parent = list.find((i) => i.sourceModule === 'proxmox-ve');
  assert.equal(child.parentIncidentId, parent.id); assert.equal(parent.childCount, 1);
  await s.advance(5_000); await s.advance(15_000);
  assert.equal(s.sent.length, 1, 'seul le parent notifie'); // parent après le délai de grâce (15 s)
  assert.equal((await s.engine.detail(parent.id)).children.length, 1);
  // Parent résolu : l'enfant redevient autonome et escalade.
  await s.fire(ev('proxmox-ve.recovered', {}, { instanceId: 'px', severity: 'info' }));
  await s.advance(5_000); await s.advance(5_000);
  const c2 = await s.engine.detail(child.id);
  assert.equal(c2.correlated, false);
  assert.equal(s.sent.length, 3); // fin du parent + notification de l'enfant

  // Enfant reçu AVANT le parent (course) : rattaché au tick, avant sa première notification.
  const r = setup({ upstream });
  await r.store.savePolicy(policy());
  await r.fire(ev('ping-monitor.down', { host: 'vm1' }, { instanceId: 'pm' }));
  await r.advance(2_000);
  await r.fire(ev('proxmox-ve.down', {}, { instanceId: 'px' }));
  await r.advance(5_000); await r.advance(15_000);
  const all = await r.engine.list();
  assert.equal(all.find((i) => i.sourceModule === 'ping-monitor').correlated, true);
  assert.equal(r.sent.length, 1);

  // Topologie indisponible : aucune corrélation, escalade immédiate (pas de délai de grâce).
  const n = setup();
  await n.store.savePolicy(policy());
  await n.fire(ev('proxmox-ve.down', {}, { instanceId: 'px' }));
  await n.fire(ev('ping-monitor.down', { host: 'vm1' }, { instanceId: 'pm' }));
  await n.advance(1_000);
  assert.equal(n.sent.length, 2);
});

test('moteur : alerte sans rétablissement expirée après staleResolveMin ; timeline plafonnée', async () => {
  const s = setup();
  s.engine.setConfig({ staleResolveMin: 30 });
  await s.fire(ev('x.slow-op', { id: 'q1' }));
  assert.equal((await s.store.listActive())[0].noRecovery, true);
  await s.advance(31 * 60_000);
  assert.equal((await s.engine.list()).length, 0);
  assert.equal((await s.store.listResolved())[0].timeline.at(-1).how, 'auto_expired');
  const s2 = setup();
  await s2.fire(ev('ping-monitor.down', { host: 'a' }));
  for (let i = 0; i < 400; i++) await s2.fire(ev('ping-monitor.down', { host: 'a' }));
  const [inc] = await s2.store.listActive();
  assert.equal(inc.occurrenceCount, 401);
  assert.ok(inc.timeline.length <= 200 && inc.timeline[0].type === 'created');
});

test('moteur : actions opérateur, statistiques, aucun secret dans la chronologie', async () => {
  const s = setup();
  await s.fire(ev('ping-monitor.down', { host: 'a', password: 'S3CRET', apiKey: 'K' }));
  const [inc] = await s.engine.list();
  await s.engine.addNote(inc.id, { by: 'op', note: 'redémarrage en cours' });
  await assert.rejects(s.engine.addNote(inc.id, { by: 'op', note: '   ' }), { message: 'invalid_request' });
  await assert.rejects(s.engine.acknowledge('nope', { by: 'op' }), { message: 'incident_not_found' });
  await s.advance(10 * 60_000);
  await s.engine.resolve(inc.id, { by: 'op' });
  await assert.rejects(s.engine.acknowledge(inc.id, { by: 'op' }), { message: 'incident_not_active' });
  const stats = await s.engine.stats(7);
  assert.equal(stats.resolved, 1); assert.equal(stats.mttrMs, 10 * 60_000);
  assert.deepEqual(stats.topSources, [{ sourceModule: 'ping-monitor', count: 1 }]);
  assert.ok(!JSON.stringify(await s.store.listResolved()).includes('S3CRET'));
  const sum = await s.engine.summary();
  assert.equal(sum.critical, 0);
});

// ── MCP ─────────────────────────────────────────────────────────────────────────────────────────────────
test('MCP : actifs triés, acquittement, maintenance destructive, statistiques', async () => {
  const manifest = JSON.parse(readFileSync(path.join(MODULES, 'incident-center/module.json'), 'utf8'));
  const tools = Object.fromEntries(manifest.mcp.tools.map((t) => [t.name, t]));
  assert.equal(tools.incident_center_create_maintenance.destructive, true);
  assert.ok(tools.incident_center_get_active.readOnly && tools.incident_center_get_stats.readOnly && !tools.incident_center_acknowledge.readOnly);
  for (const t of manifest.mcp.tools) assert.equal(typeof mcp[t.handler], 'function', t.handler);
  assert.ok(manifest.events.every((e) => e.startsWith('incident-center.')));

  const s = setup();
  await s.fire(ev('x.disk-high', { disk: '/' }));
  await s.fire(ev('ping-monitor.down', { host: 'a' }));
  const c = { engine: s.engine };
  const act = await mcp.getActive({}, c);
  assert.deepEqual(act.incidents.map((i) => i.severity), ['critical', 'warning']);
  const ack = await mcp.acknowledge({ incidentId: act.incidents[0].id, note: 'ok' }, c);
  assert.equal(ack.status, 'acknowledged');
  await assert.rejects(mcp.acknowledge({ incidentId: 'zzz' }, c), { message: 'incident_not_found' });
  const m = await mcp.createMaintenance({ targetModule: 'x', durationMinutes: 30, reason: 'test' }, c);
  assert.ok(m.maintenanceId);
  assert.equal((await mcp.getActive({}, c)).incidents.length, 1); // x.disk-high mis en maintenance
  assert.equal((await mcp.getStats({ days: 30 }, c)).days, 30);
});

// ── Forensic Context Snapshot ───────────────────────────────────────────────────────────────────────────
test('normalize : bloc standard borné, types en liste blanche, secrets expurgés', () => {
  const n = normalizePayload({ title: 'T', entity: { type: 'weird', id: 5, name: 'VM-104', ip: '10.0.0.4' }, metrics: [{ label: 'CPU', value: 98.4, unit: '%', threshold: 90 }, { label: '', value: 1 }, 'x'],
    rawOutput: 'vzdump failed password=hunter2 Authorization: Bearer abcdefghijkl1234 https://u:pw123@h/x', suggestedActions: [{ label: 'Restart', actionType: 'rm -rf', payload: { id: 1, nested: {} } }] });
  assert.equal(n.entity.type, 'service'); assert.equal(n.entity.id, '5'); assert.equal(n.metrics.length, 1);
  assert.ok(!/hunter2|abcdefghijkl1234|pw123/.test(n.rawOutput), n.rawOutput);
  assert.equal(n.suggestedActions[0].actionType, 'custom'); assert.deepEqual(n.suggestedActions[0].payload, { id: 1 });
  assert.equal(normalizePayload(null).metrics.length, 0);
  assert.ok(redact('x'.repeat(10_000)).length <= 4096);
  assert.equal(metricState({ value: 98, threshold: 90, direction: 'above' }, 'critical'), 'danger');
  assert.equal(metricState({ value: 5, threshold: 7, direction: 'below' }, 'warning'), 'warn');
  assert.equal(metricState({ value: 5, threshold: null }, 'warning'), 'unknown');
  assert.deepEqual(parseTriage('blabla {"probableCause":"Disque plein","suggestedChecks":["df -h","a","b","c"]}'), { probableCause: 'Disque plein', suggestedChecks: ['df -h', 'a', 'b'] });
});

test('forensics : payload simple (repli par module) et payload standard, rétrocompatibles', async () => {
  const s = setup({ instances: [{ moduleId: 'proxmox-ve', instanceId: 'i1', name: 'Proxmox-R730xd', enabled: true }] });
  await s.fire(ev('proxmox-ve.vm-stopped-unexpectedly', { vmid: 104, name: 'Authentik', node: 'pve1', type: 'qemu' }));
  await s.fire(ev('proxmox-ve.storage-high-usage', { storage: 'local-zfs', pct: 93.5 }, { severity: 'warning' }));
  await s.fire(ev('x.disk-high', { disk: '/', error: 'EIO password=abc', entity: { type: 'host', id: 'srv', name: 'SRV', ip: '10.1.1.1' }, title: 'Disque saturé', metrics: [{ label: 'Libre', value: 2.1, unit: 'Go', threshold: 5, direction: 'below' }] }));
  const all = await s.store.listActive();
  const vm = all.find((i) => i.eventType === 'proxmox-ve.vm-stopped-unexpectedly').diagnostics;
  assert.equal(vm.target.instanceName, 'Proxmox-R730xd'); assert.equal(vm.target.entityType, 'vm'); assert.equal(vm.target.entityName, 'VM-104 (Authentik)');
  assert.deepEqual(vm.target.deepLink, { moduleId: 'proxmox-ve', instanceId: 'i1', entityType: 'vm', entityId: '104' });
  assert.equal(vm.snapshot.topologyContext.parent.name, 'pve1');
  const st = all.find((i) => i.eventType === 'proxmox-ve.storage-high-usage').diagnostics;
  assert.equal(st.snapshot.metrics[0].value, 93.5); assert.equal(st.snapshot.metrics[0].threshold, null); assert.equal(st.snapshot.metrics[0].state, 'unknown');
  const std = all.find((i) => i.sourceModule === 'x');
  assert.equal(std.title.fr, 'Disque saturé'); assert.equal(std.sourceEntityId, 'srv');
  assert.equal(std.diagnostics.target.ipAddress, '10.1.1.1'); assert.equal(std.diagnostics.snapshot.metrics[0].state, 'warn');
  assert.ok(!std.diagnostics.snapshot.rawError.includes('abc')); assert.ok(!JSON.stringify(std.diagnostics).includes('password=abc'));
  // La liste reste légère : jamais de diagnostics complet ni rawError.
  const list = await s.engine.list();
  assert.ok(list.every((i) => i.diagnostics === undefined && i.contextLine));
  assert.equal(list.find((i) => i.eventType === 'proxmox-ve.storage-high-usage').contextLine.keyMetric.value, 93.5);
});

test('forensics : sonde lente ⇒ incident quand même créé (partial), jamais de blocage', async () => {
  const s = setup();
  s.ctx.mcp.callTool = () => new Promise(() => {}); // ne répond jamais
  const t0 = Date.now();
  await s.fire(ev('ping-monitor.down', { host: 'srv1' }));
  assert.ok(Date.now() - t0 < 9000);
  const [inc] = await s.store.listActive();
  assert.equal(inc.diagnostics.partial, true); // nom d'instance introuvable dans le délai
  assert.ok(inc.diagnostics && inc.diagnostics.target.entityName);
});

test('forensics : impact = enfants corrélés ; incident ancien sans diagnostics supporté ; MCP get_details', async () => {
  const s = setup({ upstream: [{ key: 'sw', name: 'sw-core', ips: ['10.0.0.2'], status: 'up', sources: [{ moduleId: 'network-devices', instanceId: 'swi' }] }] });
  await s.fire(ev('network-devices.down', { host: 'sw-core' }, { instanceId: 'swi', severity: 'critical' }));
  await s.fire(ev('ping-monitor.down', { host: 'srv1' }, { severity: 'critical' }));
  const parent = (await s.store.listActive()).find((i) => i.sourceModule === 'network-devices');
  const d = await s.engine.detail(parent._id);
  assert.equal(d.diagnostics.snapshot.topologyContext.impacted.length, 1);
  assert.equal(d.diagnostics.snapshot.topologyContext.impacted[0].name, 'srv1');
  // incident hérité sans diagnostics
  await s.store.saveIncident({ ...parent, _id: 'legacy', fingerprint: 'legacy', diagnostics: undefined, parentIncidentId: null, correlated: false });
  const legacy = await s.engine.detail('legacy');
  assert.equal(legacy.diagnostics, undefined);
  const out = await mcp.getDetails({ incidentId: 'legacy' }, { engine: s.engine });
  assert.equal(out.diagnostics, null);
  const full = await mcp.getDetails({ incidentId: parent._id }, { engine: s.engine });
  assert.ok(full.diagnostics.target && Array.isArray(full.diagnostics.metrics) && full.timeline.length >= 1);
  await assert.rejects(mcp.getDetails({ incidentId: 'zzz' }, { engine: s.engine }), { message: 'incident_not_found' });
});

test('triage IA : absent ⇒ rien ; présent ⇒ pending puis done ; échec ⇒ failed', async () => {
  const s = setup({ instances: [{ moduleId: 'ologicos-copilot', instanceId: 'cp', name: 'Copilot', enabled: true }] });
  const base = s.ctx.mcp.callTool;
  await s.fire(ev('ping-monitor.down', { host: 'a' }, { severity: 'critical' }));
  await s.engine.triageIdle();
  assert.equal((await s.store.listActive())[0].diagnostics.aiTriage, null); // pas de listTools ⇒ Co-Pilote indisponible
  s.ctx.mcp.listTools = () => [{ name: 'ologicos_copilot_ask_diagnostic', readOnly: true }];
  s.ctx.mcp.callTool = async (n, a, o) => (n === 'ologicos_copilot_ask_diagnostic' ? { found: true, isError: false, value: { report: '{"probableCause":"Hôte éteint","suggestedChecks":["ping","vérifier PSU"]}' } } : base(n, a, o));
  await s.fire(ev('ping-monitor.down', { host: 'b' }, { severity: 'critical' }));
  await s.engine.triageIdle();
  const b = (await s.store.listActive()).find((i) => i.sourceEntityId === 'b').diagnostics.aiTriage;
  assert.equal(b.status, 'done'); assert.equal(b.probableCause, 'Hôte éteint'); assert.equal(b.suggestedChecks.length, 2);
  s.ctx.mcp.callTool = async (n, a, o) => { if (n === 'ologicos_copilot_ask_diagnostic') throw new Error('boom'); return base(n, a, o); };
  await s.fire(ev('ping-monitor.down', { host: 'c' }, { severity: 'critical' }));
  await s.engine.triageIdle();
  assert.equal((await s.store.listActive()).find((i) => i.sourceEntityId === 'c').diagnostics.aiTriage.status, 'failed');
});

test('triage IA : désactivé par la config ⇒ aucun appel, relance 409 ; réactivé ⇒ de nouveau actif', async () => {
  const s = setup({ instances: [{ moduleId: 'ologicos-copilot', instanceId: 'cp', name: 'Copilot', enabled: true }] });
  const base = s.ctx.mcp.callTool; let asked = 0;
  s.ctx.mcp.listTools = () => [{ name: 'ologicos_copilot_ask_diagnostic', readOnly: true }];
  s.ctx.mcp.callTool = async (n, a, o) => { if (n === 'ologicos_copilot_ask_diagnostic') { asked++; return { found: true, isError: false, value: { report: '{"probableCause":"x","suggestedChecks":[]}' } }; } return base(n, a, o); };
  s.engine.setConfig({ aiTriageEnabled: false });
  await s.fire(ev('ping-monitor.down', { host: 'a' }, { severity: 'critical' }));
  await s.engine.triageIdle();
  const inc = (await s.store.listActive())[0];
  assert.equal(asked, 0); assert.equal(inc.diagnostics.aiTriage, null);
  assert.equal((await s.engine.detail(inc._id)).copilotAvailable, false);
  await assert.rejects(s.engine.retriage(inc._id), { message: 'ai_triage_disabled' });
  s.engine.setConfig({}); // clé absente ⇒ activé (rétrocompatible)
  await s.fire(ev('ping-monitor.down', { host: 'b' }, { severity: 'critical' }));
  await s.engine.triageIdle();
  assert.equal(asked, 1);
});

test('émetteurs : bloc standard (proxmox-ve, postgres-manager) — rétablissement par entité, métriques avec seuil, aucun SQL', async () => {
  const s = setup();
  const stor = (id, pct) => ({ storage: id, pct, entity: { type: 'service', id, name: id }, metrics: [{ label: 'usage', value: pct, unit: '%', threshold: 85 }] });
  await s.fire(ev('proxmox-ve.storage-high-usage', stor('local', 91)));
  await s.fire(ev('proxmox-ve.storage-high-usage', stor('tank', 96), { severity: 'critical' }));
  assert.equal((await s.engine.list()).length, 2); // une alerte par stockage (avant : fusionnées sur '-')
  await s.fire(ev('proxmox-ve.storage-recovered', stor('local', 70), { severity: 'info' }));
  const left = await s.engine.list();
  assert.deepEqual(left.map((i) => i.sourceEntityId), ['tank']);
  const d = (await s.store.listActive())[0].diagnostics;
  assert.deepEqual([d.snapshot.metrics[0].threshold, d.snapshot.metrics[0].state, d.target.entityName], [85, 'danger', 'tank']);

  const lock = { blockingPid: 42, blocked: 3, maxWaitMs: 9000, user: 'app', db: 'shop', entity: { type: 'database', id: '42', name: 'Blocking pid 42' }, metrics: [{ label: 'blocked', value: 3, unit: '', threshold: null }], rawOutput: 'blockingPid: 42\nuser: app\ndb: shop\nmaxWaitMs: 9000' };
  await s.fire(ev('postgres-manager.locks-blocking', lock));
  await s.fire(ev('postgres-manager.locks-cleared', { id: '42', entity: { type: 'database', id: '42', name: '42' } }, { severity: 'info' }));
  assert.ok(!(await s.engine.list()).some((i) => i.sourceModule === 'postgres-manager'));
  const done = (await s.store.listResolved()).find((i) => i.sourceModule === 'postgres-manager');
  assert.equal(done.diagnostics.snapshot.rawError, 'blockingPid: 42\nuser: app\ndb: shop\nmaxWaitMs: 9000');
});

// ── Gatekeeper : politiques d'alertes par instance (anti-battement) ─────────────────────────────────────
const withPolicy = (s, p) => { s.ctx.alerts = { resolve: async (m, i, t) => (p ? { eventKey: t, enabled: true, consecutiveCount: 1, cooldownMinutes: 0, severityOverride: null, intervalSec: 30, ...p } : null) }; return s; };

test('gatekeeper : sans politique déclarée, passage direct (rétrocompatible)', async () => {
  const s = withPolicy(setup(), null);
  await s.fire(ev('ping-monitor.down', { host: 'srv1' }));
  assert.equal((await s.engine.list()).length, 1);
  assert.equal((await s.engine.observing()).length, 0);
});

test('gatekeeper : alerte désactivée → ignorée silencieusement (ni incident ni notification)', async () => {
  const s = withPolicy(setup(), { enabled: false });
  await s.store.savePolicy(policy());
  await s.fire(ev('ping-monitor.down', { host: 'srv1' }));
  await s.advance(60_000);
  assert.equal((await s.engine.list()).length, 0);
  assert.equal(s.sent.length, 0);
  assert.equal(s.engine.gateStats().droppedByPolicy, 1);
});

test('gatekeeper : N=3 à 30 s → observation 1/3, 2/3, puis incident « confirmé » à 60 s, escalade seulement après', async () => {
  const s = withPolicy(setup(), { consecutiveCount: 3 });
  await s.store.savePolicy(policy());
  await s.fire(ev('ping-monitor.down', { host: 'srv1' }));
  assert.equal((await s.engine.list()).length, 0);
  let [o] = await s.engine.observing();
  assert.deepEqual([o.streak, o.required, o.sourceEntityId], [1, 3, 'srv1']);
  await s.advance(30_000);
  [o] = await s.engine.observing();
  assert.equal(o.streak, 2);
  assert.equal((await s.engine.list()).length, 0);
  assert.equal(s.sent.length, 0);
  await s.advance(30_000);
  const list = await s.engine.list();
  assert.equal(list.length, 1);
  assert.equal((await s.engine.observing()).length, 0);
  const inc = await s.store.getIncident(list[0].id);
  assert.ok(inc.timeline.some((t) => t.type === 'confirmed' && t.count === 3));
  await s.advance(5_000);
  assert.ok(s.sent.length >= 1); // l'escalade ne démarre qu'après confirmation
});

test('gatekeeper : un rétablissement pendant l\'observation remet le compteur à zéro (aucun incident)', async () => {
  const s = withPolicy(setup(), { consecutiveCount: 3 });
  await s.fire(ev('ping-monitor.down', { host: 'srv1' }));
  await s.advance(10_000);
  await s.fire(ev('ping-monitor.recovered', { host: 'srv1' }, { severity: 'info' }));
  assert.equal((await s.engine.observing()).length, 0);
  await s.advance(120_000);
  assert.equal((await s.engine.list()).length, 0);
  // une nouvelle panne repart de 1/3
  await s.fire(ev('ping-monitor.down', { host: 'srv1' }));
  assert.equal((await s.engine.observing())[0].streak, 1);
});

test('gatekeeper : severityOverride, cooldown et politique disparue', async () => {
  const s = withPolicy(setup(), { severityOverride: 'warning' });
  await s.fire(ev('ping-monitor.down', { host: 'srv1' }));
  assert.equal((await s.engine.list())[0].severity, 'warning'); // 'down' est critique par défaut
  await s.fire(ev('ping-monitor.recovered', { host: 'srv1' }, { severity: 'info' }));
  withPolicy(s, { cooldownMinutes: 15 });
  await s.advance(5 * 60_000);
  await s.fire(ev('ping-monitor.down', { host: 'srv1' }));
  assert.equal((await s.engine.list()).length, 0); // résolu il y a < 15 min
  await s.advance(11 * 60_000);
  await s.fire(ev('ping-monitor.down', { host: 'srv1' }));
  assert.equal((await s.engine.list()).length, 1);

  const t = withPolicy(setup(), { consecutiveCount: 3 });
  await t.fire(ev('ping-monitor.down', { host: 'srv9' }));
  withPolicy(t, null); // instance supprimée : l'observation est abandonnée, jamais confirmée
  await t.advance(120_000);
  assert.equal((await t.engine.list()).length, 0);
  assert.equal((await t.engine.observing()).length, 0);
});

test('gatekeeper : suppression d\'une instance (core.instance.removed) → observations purgées', async () => {
  const s = withPolicy(setup(), { consecutiveCount: 3 });
  await s.fire(ev('ping-monitor.down', { host: 'srv1' }));
  assert.equal((await s.engine.observing()).length, 1);
  s.engine.handleEvent({ type: 'core.instance.removed', severity: 'info', payload: { moduleId: 'ping-monitor', instanceId: 'i1' } });
  await s.engine.idle();
  assert.equal((await s.engine.observing()).length, 0);
});

test('classify : unité, pool, AP… identifient l\'entité (un incident par service)', () => {
  for (const [type, payload, id] of [
    ['linux-host-monitor.service-failed', { unit: 'nginx.service' }, 'nginx.service'], ['truenas.pool-degraded', { pool: 'tank' }, 'tank'],
    ['cisco-mobility-express.ap-disjoined', { ap: 'ap-salon', model: 'x' }, 'ap-salon'], ['voip-ms.sip.unregistered', { account: '100_a' }, '100_a'],
  ]) assert.equal(classify(ev(type, payload)).entityId, id, type);
  assert.equal(classify(ev('linux-host-monitor.service-recovered', { unit: 'nginx.service' }, { severity: 'info' })).entityId, 'nginx.service');
});

test('moteur : deux services en échec = deux incidents ; le rétablissement de l\'un ne ferme pas l\'autre', async () => {
  const docs = new Map();
  const store = {
    newId: (() => { let n = 0; return () => `inc${++n}`; })(),
    saveIncident: async (d) => { docs.set(d._id, structuredClone(d)); },
    getIncident: async (id) => structuredClone(docs.get(String(id)) ?? null),
    findActiveByFingerprint: async (fp) => structuredClone([...docs.values()].find((d) => d.fingerprint === fp && d.active) ?? null),
    listActive: async () => structuredClone([...docs.values()].filter((d) => d.active)),
    listPolicies: async () => [], listMaintenances: async () => [], getPolicy: async () => null,
    findResolvedSince: async () => null, getPending: async () => null, listPending: async () => [], deletePending: async () => {}, savePending: async () => {},
  };
  const label = { fr: 'Service en échec', en: 'Service failed' };
  const engine = createEngine({
    events: { emit() {} }, logger: {},
    catalog: { listEvents: () => [{ moduleId: 'linux-host-monitor', type: 'linux-host-monitor.service-failed', label }, { moduleId: 'linux-host-monitor', type: 'linux-host-monitor.service-recovered' }] },
  }, store);
  for (const unit of ['nginx.service', 'cron.service']) engine.handleEvent(ev('linux-host-monitor.service-failed', { unit }));
  await engine.idle();
  let active = await store.listActive();
  assert.deepEqual(active.map((i) => i.sourceEntityId).sort(), ['cron.service', 'nginx.service']);
  const nginx = active.find((i) => i.sourceEntityId === 'nginx.service');
  assert.deepEqual(nginx.title, { fr: 'Service en échec : nginx.service', en: 'Service failed: nginx.service' });
  assert.equal(nginx.diagnostics.target.entityName, 'nginx.service');
  engine.handleEvent(ev('linux-host-monitor.service-recovered', { unit: 'nginx.service' }, { severity: 'info' }));
  await engine.idle();
  active = await store.listActive();
  assert.deepEqual(active.map((i) => i.sourceEntityId), ['cron.service']);
});

test('moteur : redémarrage ou mise à jour → sourdine, puis réouverture seulement si la panne persiste', async () => {
  const s = setup();
  await s.store.savePolicy(policy());
  const transientUntil = new Date(s.clock.t + 60_000);
  await s.fire(ev('ping-monitor.down', { host: 'a' }, { transientUntil }));
  await s.fire(ev('ping-monitor.down', { host: 'b' }, { transientUntil }));
  await s.advance(5_000);
  await s.fire(ev('ping-monitor.recovered', { host: 'a' }, { severity: 'info' }));
  assert.equal(s.sent.length, 0);
  await s.advance(60_000);
  await s.advance(5_000);
  const list = await s.engine.list();
  assert.deepEqual(list.map((i) => [i.sourceEntityId, i.status]), [['b', 'open']]);
  assert.equal(s.sent.length, 1);
});
