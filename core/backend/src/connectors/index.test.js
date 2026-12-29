import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { createMongoConnector } from './mongo.js';
import { createConnectors, CONNECTOR_NAMES } from './index.js';
import { loadModules } from '../module-loader/index.js';
import { createBus } from '../events/bus.js';

const code = (p) => p.then(() => 'no-error', (e) => e.code);

// ---------- Mongo externe (faux client : pas de mongod dans l'environnement de test) ----------
function fakeFactory({ failConnect = false } = {}) {
  const made = [];
  return {
    made,
    factory: (uri, opts) => {
      const c = {
        uri, opts, connects: 0, closed: false,
        connect: async () => { c.connects++; if (failConnect) throw new Error(`failed to connect ${uri}`); },
        db: (name) => ({ name, command: async () => ({ ok: 1 }) }),
        close: async () => { c.closed = true; },
      };
      made.push(c);
      return c;
    },
  };
}

test('mongo : client poolé par URI, fermé après inactivité, recréé ensuite', async () => {
  const f = fakeFactory();
  const m = createMongoConnector({ clientFactory: f.factory, idleMs: 50 });
  const t = { uri: 'mongodb://h1:27017', db: 'app' };
  assert.equal((await m.ping(t)).ok, true);
  await m.ping(t);
  assert.equal(f.made.length, 1);
  assert.equal(await m.withDb(t, async (db) => db.name), 'app');
  await m.ping({ uri: 'mongodb://h2:27017' });
  assert.equal(f.made.length, 2, 'URI différente → client distinct');
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(f.made.every((c) => c.closed), 'clients inactifs fermés');
  await m.ping(t);
  assert.equal(f.made.length, 3);
  await m.close();
});

test('mongo : URI invalide, échec de connexion non mis en cache, identifiants masqués', async () => {
  const m0 = createMongoConnector({ clientFactory: fakeFactory().factory });
  assert.equal(await code(m0.ping({ uri: 'http://x' })), 'INVALID_TARGET');
  assert.equal(await code(m0.ping({})), 'INVALID_TARGET');

  const f = fakeFactory({ failConnect: true });
  const m = createMongoConnector({ clientFactory: f.factory });
  const e = await m.ping({ uri: 'mongodb://admin:SuperSecret@h:27017' }).catch((x) => x);
  assert.equal(e.code, 'CONNECT');
  assert.ok(!e.message.includes('SuperSecret'), e.message);
  await m.ping({ uri: 'mongodb://admin:SuperSecret@h:27017' }).catch(() => {});
  assert.equal(f.made.length, 2, 'un échec n\'est pas mis en cache');
});

// ---------- Restriction par module ----------
test('forModule : seuls les connecteurs déclarés sont accessibles', async () => {
  const all = createConnectors();
  const view = all.forModule(['rest', 'snmp']);
  assert.equal(typeof view.rest.request, 'function');
  assert.equal(typeof view.snmp.get, 'function');
  assert.throws(() => view.ssh, /non déclaré/);
  assert.throws(() => view.mongo, /non déclaré/);
  assert.deepEqual(Object.keys(view).sort(), ['rest', 'snmp']);
  assert.equal(view.inexistant, undefined);
  assert.equal('ssh' in view, false);
  assert.deepEqual(CONNECTOR_NAMES, ['rest', 'ssh', 'telnet', 'snmp', 'mongo', 'ipmi', 'mssql', 'pg', 'mysql', 'oracle', 'net', 'docker', 'websocket', 'winrm', 'nut', 'wol']);
  assert.deepEqual(Object.keys(all.forModule([])), []);
  await all.close();
});

// ---------- Intégration avec le chargeur de modules ----------
let dir;
before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ologicos-conn-'));
  const mk = async (id, connectors, code) => {
    await mkdir(path.join(dir, id, 'backend'), { recursive: true });
    await writeFile(path.join(dir, id, 'module.json'), JSON.stringify({ id, version: '1.0.0', apiVersion: 1, category: 'test', name: id, connectors, instanceConfig: { schema: [] } }));
    await writeFile(path.join(dir, id, 'backend', 'index.js'), code);
  };
  await mk('restonly', ['rest'], 'export async function register(ctx) { ctx.router.get("/t", async () => ({ rest: typeof ctx.connectors.rest.request, ssh: (() => { try { return typeof ctx.connectors.ssh; } catch (e) { return "refusé: " + e.message; } })() })); }');
  await mk('nothing', [], 'export async function register(ctx) { ctx.router.get("/t", async () => { try { ctx.connectors.rest; return "accès"; } catch { return "refusé"; } }); }');
});
after(() => rm(dir, { recursive: true, force: true }));

test('chargeur : ctx.connectors limité aux connecteurs du manifeste', async () => {
  const app = Fastify({ logger: false });
  const connectors = createConnectors();
  const registry = new Map();
  await loadModules({ app, modulesDir: dir, registry, bus: createBus(), crypto: {}, db: {}, getInstance: async () => null, connectors });
  assert.equal(registry.get('restonly').status, 'loaded');
  assert.equal(registry.get('nothing').status, 'loaded');
  const a = (await app.inject({ url: '/api/modules/restonly/t' })).json();
  assert.equal(a.rest, 'function');
  assert.match(a.ssh, /refusé: .*ssh.*non déclaré/);
  assert.equal((await app.inject({ url: '/api/modules/nothing/t' })).body, 'refusé');
  await app.close();
  await connectors.close();
});
