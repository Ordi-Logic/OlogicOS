// Module ceph : client REST (login par jeton), collecte/transitions, validation, registre d'opérations, manifeste.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createClient } from '../../../modules-enterprise/ceph/backend/client.js';
import { summarize, collect } from '../../../modules-enterprise/ceph/backend/collect.js';
import * as O from '../../../modules-enterprise/ceph/backend/ops.js';
import * as V from '../../../modules-enterprise/ceph/backend/validate.js';
import { assertWritable } from '../../../modules-enterprise/ceph/backend/routes.js';
import { forget } from '../../../modules-enterprise/ceph/backend/state.js';

const manifest = JSON.parse(fs.readFileSync(new URL('../../../modules-enterprise/ceph/module.json', import.meta.url), 'utf8'));
const PW = 'S3CRET-ceph-pw';
const inst = (over = {}) => ({ id: 'i1', enabled: true, config: { host: 'ceph.lan', port: 8443, username: 'admin', password: PW, readOnlyMode: false, ...over } });

/** Faux connecteur rest : implémente le fournisseur de jeton (1 login, renouvelé sur 401) et enregistre les appels. */
function fakeRest(routes) {
  const calls = []; const logins = [];
  let token = 'tok-1';
  const rest = {
    calls, logins, expire() { token = 'tok-2'; },
    async request(o) {
      calls.push(o);
      if (o.path === 'api/auth') { logins.push(o.json); return { status: 201, ok: true, body: { token } }; }
      const t = o.auth?.type === 'token' ? await o.auth.provider.fetch() : null; // pas de cache ici : on vérifie la forme
      const h = routes[`${o.method} ${o.path}`];
      if (!h) return { status: 404, ok: false, body: null };
      return { status: 200, ok: true, body: typeof h === 'function' ? h(o, t) : h };
    },
  };
  return rest;
}
const ctxOf = (rest) => ({ connectors: { rest }, events: { emit: (...a) => ctxOf.events.push(a) }, });
ctxOf.events = [];

const HEALTH = {
  health: { status: 'HEALTH_WARN', checks: { OSD_DOWN: { severity: 'HEALTH_WARN', summary: { message: '1 osds down' } } } },
  osd_map: { osds: [{ osd: 0, up: true, in: true }, { osd: 1, up: false, in: true }] },
  mon_status: { quorum: [0, 1, 2], monmap: { mons: [{}, {}, {}] } },
  df: { stats: { total_bytes: 1000, total_used_raw_bytes: 850 } },
  pg_info: { statuses: { 'active+clean': 90, 'active+degraded': 10 } },
  client_perf: { read_bytes_sec: 10, write_bytes_sec: 20, read_op_per_sec: 1, write_op_per_sec: 2 },
};

test('manifeste : connecteur rest, outils tous qualifiés, événements déclarés traduits', () => {
  assert.deepEqual(manifest.connectors, ['rest']);
  for (const t of manifest.mcp.tools) assert.ok(t.readOnly === true || typeof t.destructive === 'boolean', t.name);
  for (const t of manifest.mcp.tools) assert.match(t.name, /^ceph_/);
  for (const l of ['fr', 'en']) {
    const loc = JSON.parse(fs.readFileSync(new URL(`../../../modules-enterprise/ceph/locales/${l}.json`, import.meta.url), 'utf8'));
    for (const e of manifest.events) assert.ok(loc.events[e.replace('ceph.', '')], `${l}:${e}`);
    for (const f of manifest.instanceConfig.schema) assert.ok(loc.module.fields[f.key], `${l}:field ${f.key}`);
  }
});

test('client : login POST /api/auth avec identifiants, Accept versionné, jeton Bearer fourni au connecteur', async () => {
  const rest = fakeRest({ 'GET api/health/minimal': HEALTH });
  const body = await createClient(inst(), ctxOf(rest)).get('api/health/minimal');
  assert.equal(body.health.status, 'HEALTH_WARN');
  assert.deepEqual(rest.logins[0], { username: 'admin', password: PW });
  const call = rest.calls.find((c) => c.path === 'api/health/minimal');
  assert.equal(call.auth.type, 'token');
  assert.equal(call.headers.accept, 'application/vnd.ceph.api.v1.0+json');
  assert.equal(call.baseUrl, 'https://ceph.lan:8443/');
  assert.equal(call.insecure, false); // TLS vérifié par défaut
});

test('client : codes d\'erreur génériques, aucun secret dans l\'erreur', async () => {
  const rest = fakeRest({});
  await assert.rejects(createClient(inst(), ctxOf(rest)).get('api/inconnu'), (e) => e.code === 'NOT_FOUND' && !String(e.message).includes(PW));
  await assert.rejects(async () => createClient(inst({ password: '' }), ctxOf(rest)), (e) => e.code === 'AUTH');
  await assert.rejects(async () => createClient(inst({ host: 'bad host;rm' }), ctxOf(rest)), (e) => e.code === 'invalid_target');
  const boom = { request: async () => { throw Object.assign(new Error(`connect failed ${PW}`), { code: 'CONNECT' }); } };
  await assert.rejects(createClient(inst(), ctxOf(boom)).get('api/x'), (e) => e.code === 'CONNECT' && !String(e.message).includes(PW));
});

test('summarize : santé, OSD, PG, capacité', () => {
  const s = summarize(HEALTH, { capacityWarnPct: 80 });
  assert.equal(s.status, 'degraded');
  assert.deepEqual(s.osd, { total: 2, up: 1, in: 2, down: [1] });
  assert.deepEqual(s.mon, { total: 3, quorum: 3 });
  assert.equal(s.pg.clean, 90); assert.equal(s.pg.total, 100);
  assert.equal(s.capacity.usedPct, 85);
  assert.equal(s.checks[0].code, 'OSD_DOWN');
  assert.equal(summarize({}, {}).status, 'down'); // réponse vide = HEALTH_ERR
});

test('collecte : événements sur transition seulement ; cible injoignable = down sans exception', async () => {
  forget('i1');
  const events = []; const ctx = { events: { emit: (n, d, o) => events.push([n, d, o?.severity]) } };
  let health = HEALTH;
  const rest = fakeRest({ 'GET api/health/minimal': () => health });
  ctx.connectors = { rest };
  const i = inst();
  assert.equal((await collect(i, ctx, { force: true })).status, 'degraded');
  assert.ok(events.some((e) => e[0] === 'ceph.osd_down' && e[1].osd === 1));
  assert.ok(events.some((e) => e[0] === 'ceph.capacity_high'));
  const n = events.filter((e) => e[0] === 'ceph.osd_down').length;
  await collect(i, ctx, { force: true });
  assert.equal(events.filter((e) => e[0] === 'ceph.osd_down').length, n); // pas de répétition
  health = { ...HEALTH, health: { status: 'HEALTH_OK' }, osd_map: { osds: [{ osd: 0, up: true, in: true }, { osd: 1, up: true, in: true }] } };
  await collect(i, ctx, { force: true });
  assert.ok(events.some((e) => e[0] === 'ceph.osd_up'));
  assert.ok(events.some((e) => e[0] === 'ceph.health_changed' && e[1].to === 'HEALTH_OK'));
  ctx.connectors = { rest: { request: async () => { throw Object.assign(new Error('x'), { code: 'TIMEOUT' }); } } };
  assert.deepEqual(await collect(i, ctx, { force: true }), { status: 'down', error: 'TIMEOUT' });
  assert.ok(events.some((e) => e[0] === 'ceph.down' && e[2] === 'critical'));
});

test('validation : listes blanches et bornes', () => {
  assert.equal(V.name('rbd-pool_1'), 'rbd-pool_1');
  for (const bad of ['', '../x', 'a b', 'a;b', 'a/b', '-x', 'x'.repeat(200), 5, null]) assert.throws(() => V.name(bad), { code: 'invalid_input' }, String(bad));
  assert.equal(V.imageSpec('rbd/disk1'), 'rbd/disk1');
  for (const bad of ['disk1', 'a/b/c/d', 'rbd/../x', 'rbd/']) assert.throws(() => V.imageSpec(bad), { code: 'invalid_input' });
  assert.equal(V.entity('client.admin'), 'client.admin');
  assert.throws(() => V.entity('admin'), { code: 'invalid_input' });
  assert.throws(() => V.osdId(-1)); assert.throws(() => V.osdId('1; x'));
  assert.throws(() => V.pgNum(30)); assert.equal(V.pgNum(64), 64);
  assert.throws(() => V.weight(1.5));
  assert.deepEqual(V.flags(['noout', 'noout']), ['noout']);
  assert.throws(() => V.flags(['rm -rf']));
  assert.throws(() => V.confirmName('p', 'q'), { code: 'confirmation_required' });
});

test('opérations : mutation exécutée avec chemin encodé ; suppression exige la confirmation ; clés cephx masquées', async () => {
  const rest = fakeRest({ 'PUT api/osd/3/mark': { ok: 1 }, 'DELETE api/pool/data': {}, 'DELETE api/block/image/rbd%2Fdisk1': {},
    'GET api/cluster/user': [{ entity: 'client.a', key: 'AQSECRETKEY==', caps: {} }] });
  const ctx = ctxOf(rest);
  assert.deepEqual(await O.mutate('osd_mark', inst(), ctx, { id: 3, action: 'out' }), { ok: true });
  assert.deepEqual(rest.calls.find((c) => c.path === 'api/osd/3/mark').json, { action: 'out' });
  await assert.rejects(O.mutate('pool_delete', inst(), ctx, { name: 'data', confirm: 'autre' }), { code: 'confirmation_required' });
  assert.deepEqual(await O.mutate('pool_delete', inst(), ctx, { name: 'data', confirm: 'data' }), { ok: true });
  await O.mutate('rbd_image_delete', inst(), ctx, { image: 'rbd/disk1', confirm: 'rbd/disk1' });
  await assert.rejects(O.mutate('osd_mark', inst(), ctx, { id: 3, action: 'format' }), { code: 'invalid_input' });
  await assert.rejects(O.mutate('inexistante', inst(), ctx, {}), { code: 'NOT_FOUND' });
  const users = await O.read('authUsers', inst(), ctx);
  assert.equal(JSON.stringify(users).includes('AQSECRETKEY'), false);
});

test('lecture seule : toute mutation refusée sauf readOnlyMode === false', () => {
  assert.throws(() => assertWritable({ config: {} }), { code: 'read_only' });
  assert.throws(() => assertWritable({ config: { readOnlyMode: true } }), { code: 'read_only' });
  assert.doesNotThrow(() => assertWritable({ config: { readOnlyMode: false } }));
  for (const [name, m] of Object.entries(O.MUTATIONS)) assert.equal(typeof m.destructive, 'boolean', name);
});
