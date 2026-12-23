import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createModulesSync } from './modules-sync.js';
import { createSelfUpdater } from '../satellite/self-update.js';
import { createSource } from '../modules-catalog/source.js';

const T = (c) => c.repeat(40);
const tick = () => new Promise((r) => setTimeout(r, 10));
function harness({ lock, fail = null } = {}) {
  const sent = []; const events = []; const rows = new Map(); const online = new Set(['s1', 's2']);
  const registry = new Map([['alpha', { manifest: { id: 'alpha' } }], ['unique', { manifest: { id: 'unique', singleton: true } }]]);
  const l = lock ?? { modules: { alpha: { edition: 'pro', version: '1.0.0', sha: T('a'), tree: T('b') }, unique: { edition: 'pro', version: '1.0.0', sha: T('a'), tree: T('c') } }, removed: ['vieux'] };
  const sync = createModulesSync({
    version: '0.22.0', registry, catalog: { readLock: async () => l }, bus: { emit: (e) => events.push(e) }, log: {},
    hub: { isOnline: (id) => online.has(id), modulesSync: async (id, m) => { sent.push([id, m]); if (fail) throw Object.assign(new Error(fail), { code: fail }); } },
    service: { get: async (id) => rows.get(id) ?? {}, touch: async (id, s) => { rows.set(id, { ...rows.get(id), ...s }); } },
  });
  return { sync, sent, events, rows, online, lock: l };
}

test('écart → seuls les modules délégables, un satellite à la fois, puis plus rien', async () => {
  const h = harness();
  for (const s of ['s1', 's2']) h.sync.onState(s, s, { version: '0.22.0', modules: { alpha: T('0'), vieux: T('1') } });
  await tick();
  assert.equal(h.sent.length, 1); assert.deepEqual([h.sent[0][1].put.map((m) => m.id), h.sent[0][1].remove], [['alpha'], ['vieux']]);
  await h.sync.onResult('s1', { status: 'completed' }); await tick();
  assert.equal(h.sent[1][0], 's2');
  h.sync.onState('s1', 's1', { version: '0.22.0', modules: { alpha: T('b') } }); await h.sync.onResult('s2', { status: 'completed' }); await tick();
  assert.equal(h.sent.length, 2); assert.equal(h.rows.get('s1').modulesSync.status, 'completed');
});

test('version différente : rien ; échec : événement, pas de nouvelle tentative avant un changement de liste', async () => {
  const h = harness({ fail: 'LOCAL_CHANGES' }); const st = { version: '0.22.0', modules: { alpha: T('0') } };
  h.sync.onState('s1', 's1', { ...st, version: '0.21.0' }); await tick(); assert.equal(h.sent.length, 0);
  h.sync.onState('s1', 'Lyon', st); await tick();
  assert.deepEqual(h.events.map((e) => [e.type, e.payload.code]), [['core.satellite.modules_failed', 'LOCAL_CHANGES']]);
  h.sync.onState('s1', 'Lyon', st); await tick(); assert.equal(h.sent.length, 1);
  h.lock.modules.alpha.tree = T('d'); h.sync.syncAll(); await tick(); assert.equal(h.sent.length, 2);
});

test('satellite : SHA hors de main, module du cœur ou demande malformée refusés ; désactivation respectée', async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'sat-')); const rootDir = path.join(dataDir, 'app');
  mkdirSync(path.join(rootDir, 'modules/base'), { recursive: true }); writeFileSync(path.join(rootDir, 'package.json'), '{"version":"0.22.0"}'); writeFileSync(path.join(rootDir, 'modules/base/module.json'), '{"id":"base","version":"1.0.0"}');
  const sent = []; let status = 'diverged';
  const { createServer } = await import('node:http');
  const srv = createServer((q, s) => s.end(JSON.stringify(q.url.includes('/compare/') ? { status } : {}))); await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => { srv.closeAllConnections(); srv.close(); });
  const u = createSelfUpdater({ dataDir, rootDir, env: { DEPLOYMENT_MODE: 'standalone' }, log: {}, version: '0.22.0', send: (e, m) => sent.push([e, m]), options: { catalog: { source: createSource({ githubBase: `http://127.0.0.1:${srv.address().port}` }) } } }); t.after(() => u.stop());
  const put = [{ id: 'alpha', edition: 'pro', version: '1.0.0', sha: T('a'), tree: T('b') }];
  await assert.rejects(u.syncModules({ put }), { code: 'COMMIT_NOT_ON_MAIN' });
  await assert.rejects(u.syncModules({ remove: ['base'] }), { code: 'MODULE_REQUIRED' });
  for (const bad of [{}, { put: 'x' }, { remove: ['../x'] }, { put: [{ ...put[0], edition: 'core' }] }, { put: [{ ...put[0], tree: 'zz' }] }]) await assert.rejects(u.syncModules(bad), { code: 'BAD_REQUEST' });
  await u.announce(); assert.equal(sent[0][0], 'modulesState'); assert.deepEqual(Object.keys(sent[0][1].modules), ['base']);
  const off = createSelfUpdater({ dataDir, rootDir, env: { OLOGICOS_SATELLITE_SELF_UPDATE: 'false' }, log: {}, version: '0.22.0' }); t.after(() => off.stop());
  await assert.rejects(off.syncModules({ put }), { code: 'DISABLED' });
});
