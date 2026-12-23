// Régression : un secret d'instance stocké ne doit jamais partir vers une autre cible via `POST /test-connection`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { moduleUrl, needs } from './test-module-paths.js';

const SECRET = 'stored-SENTINEL-secret';
const cases = [
  { module: 'opnsense', config: { host: '10.0.0.1', port: 443, apiKey: SECRET, apiSecret: SECRET }, body: { host: '10.0.0.1' }, moves: [{ host: '6.6.6.6' }, { port: 8443 }] },
  { module: 'proxmox-ve', config: { host: '10.0.0.1', port: 8006, apiTokenId: 'root@pam!t', apiTokenSecret: SECRET }, body: { host: '10.0.0.1' }, moves: [{ host: '6.6.6.6' }, { port: 9999 }] },
  { module: 'server-oob', config: { host: '10.0.0.1', httpsPort: 443, username: 'root', password: SECRET }, body: { host: '10.0.0.1' }, moves: [{ host: '6.6.6.6' }, { httpsPort: 8443 }, { username: 'other' }] },
  { module: 'network-devices', config: { host: '10.0.0.1', sshPort: 22, username: 'admin', password: SECRET, snmpCommunity: SECRET }, body: { host: '10.0.0.1', modelId: 'x' }, moves: [{ host: '6.6.6.6' }, { sshPort: 2222 }, { snmpPort: 1161 }, { telnetPort: 2323 }] },
  { module: 'cisco-mobility-express', config: { host: '10.0.0.1', sshPort: 22, username: 'admin', password: SECRET }, body: { host: '10.0.0.1' }, moves: [{ host: '6.6.6.6' }, { sshPort: 2222 }] },
  { module: 'sqlserver-manager', config: { host: '10.0.0.1', port: 1433, username: 'sa', password: SECRET }, body: { host: '10.0.0.1' }, moves: [{ host: '6.6.6.6' }, { port: 14330 }, { sqlInstance: 'OTHER' }, { username: 'other' }] },
];

async function handlerOf(moduleId, config) {
  let handler = null;
  const reads = [];
  const router = new Proxy({}, {
    get: (_, method) => (method === 'requireRole' ? () => async () => {} : (path, _opts, fn) => {
      if (method === 'post' && path === '/test-connection') handler = fn;
    }),
  });
  // Le secret n'est « utilisé » que s'il est lu depuis la config stockée : on compte les lectures des champs secrets.
  const tracked = new Proxy(config, {
    get: (o, k) => { if (o[k] === SECRET) reads.push(k); return o[k]; },
  });
  const blocked = new Proxy({}, { get: () => new Proxy(function () {}, { get: () => () => { throw new Error('réseau bloqué'); }, apply: () => { throw new Error('réseau bloqué'); } }) });
  const noop = () => {};
  const ctx = {
    moduleId, router, connectors: blocked,
    getInstance: async () => ({ id: 'i1', moduleId, enabled: true, config: tracked }),
    db: new Proxy({}, { get: () => () => ({}) }), events: { emit: noop, on: noop }, logger: { warn: noop, info: noop, error: noop, child() { return this; } },
  };
  const { createRoutes } = await import(moduleUrl(moduleId, 'backend/routes.js').href);
  await createRoutes(ctx);
  assert.ok(handler, `route /test-connection de ${moduleId}`);
  return { call: (body) => handler({ body: { instanceId: 'i1', ...body } }, {}).catch(() => null), reads };
}

for (const c of cases) {
  test(`${c.module} : test-connection réutilise le secret stocké sur la même cible`, needs(c.module), async () => {
    const h = await handlerOf(c.module, c.config);
    await h.call(c.body);
    assert.ok(h.reads.length > 0);
  });
  for (const move of c.moves) {
    test(`${c.module} : test-connection refuse de réutiliser le secret si ${Object.keys(move)[0]} change`, needs(c.module), async () => {
      const h = await handlerOf(c.module, c.config);
      const r = await h.call({ ...c.body, ...move });
      assert.deepEqual(h.reads, []);
      assert.deepEqual(r, { ok: false, error: 'invalid_input' });
    });
  }
}
