import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import Ajv from 'ajv';
import { normConfig, normObject } from '../../../modules-pro/traefik/backend/validate.js';
import { renderDynamic, renderStatic } from '../../../modules-pro/traefik/backend/render.js';
import { installScript } from '../../../modules-pro/traefik/backend/native.js';
import { createService } from '../../../modules-pro/traefik/backend/service.js';

const PASSWORD = 'api-password-123456';
const config = (over = {}) => ({ mode: 'docker', hostRef: 'h1', apiPassword: PASSWORD, baseDomain: 'home.lan', ...over });
const exposure = (over = {}) => ({ moduleId: 'adguard-home', instanceId: 'a1', exposeId: 'ui', instanceName: 'AdGuard Maison', protocol: 'http', host: '10.0.0.5', port: 3000, subdomain: null, tls: true, middlewares: [], ...over });

function memoryDb() {
  const data = new Map();
  const match = (d, f) => Object.entries(f).every(([k, v]) => d[k] === v);
  const col = (name) => {
    const rows = data.get(name) ?? data.set(name, []).get(name);
    return {
      find: (f) => ({ toArray: async () => rows.filter((d) => match(d, f)) }),
      findOne: async (f) => rows.find((d) => match(d, f)) ?? null,
      updateOne: async (f, u) => { const d = rows.find((x) => match(x, f)); if (d) Object.assign(d, u.$set); else rows.push({ ...f, ...u.$set }); },
      deleteOne: async (f) => { const i = rows.findIndex((d) => match(d, f)); if (i < 0) return { deletedCount: 0 }; rows.splice(i, 1); return { deletedCount: 1 }; },
    };
  };
  return { forInstance: (i) => ({ collection: (n) => col(`${i}:${n}`) }) };
}

function setup({ healthy = () => true, now, net } = {}) {
  const calls = [];
  const events = [];
  const list = [exposure()];
  const target = { DIR: '/etc/traefik', address: async () => '10.0.0.2', apply: async (_c, _i, _cfg, files, o) => calls.push({ files, ...o }), uninstall: async () => {}, logs: async () => ['l'] };
  const ctx = {
    db: memoryDb(),
    exposure: { list: async () => list },
    events: { emit: (type, payload) => events.push({ type, payload }) },
    connectors: { net, rest: { request: async () => (healthy() ? { ok: true, status: 200, body: { http: { routers: { total: 2 } } } } : { ok: false, status: 500 }) } },
  };
  const service = createService(ctx, { targets: { docker: target, native: target }, sleep: async () => {}, ...(now ? { now } : {}) });
  return { service, calls, events, list };
}
const inst = (over) => ({ id: 'i1', config: config(over) });

test('validation : entrées hostiles refusées', () => {
  assert.throws(() => normConfig(config({ version: '3.0.0; rm -rf /' })), { code: 'invalid_input', field: 'version' });
  assert.throws(() => normConfig(config({ baseDomain: 'a`) || PathPrefix(`/' })), { field: 'baseDomain' });
  assert.throws(() => normConfig(config({ apiPort: 80 })), { field: 'apiPort' });
  assert.throws(() => normConfig(config({ apiPassword: 'court' })), { field: 'apiPassword' });
  assert.throws(() => normConfig(config({ acmeChallenge: 'dns', acmeEmail: 'a@b.fr', dnsProvider: 'constructor', dnsToken: 'x'.repeat(20) })), { field: 'dnsProvider' });
  assert.throws(() => normObject('router', { name: 'ol-api', hosts: ['a.lan'], service: 's' }), { field: 'name' });
  assert.throws(() => normObject('router', { name: 'r', hosts: ['a`)'], service: 's' }), { field: 'hosts' });
  assert.throws(() => normObject('service', { name: 's', urls: ['http://u:p@host'] }), { field: 'urls' });
  assert.throws(() => normObject('middleware', { name: 'm', type: 'plugin' }), { field: 'type' });
});

test('rendu : API protégée, mot de passe absent, exposition publiée en HTTPS avec redirection', () => {
  const cfg = normConfig(config());
  const { config: out, published, skipped } = renderDynamic(cfg, [], [exposure(), exposure({ instanceId: 'a2', host: 'localhost', instanceName: 'Local' })]);
  assert.equal(published[0].url, 'https://adguard-maison.home.lan');
  assert.deepEqual(out.http.routers['ol-api'].middlewares, ['ol-api-auth']);
  // Tableau de bord accessible sur le même port protégé ; la racine redirige vers /dashboard/.
  assert.deepEqual(out.http.routers['ol-dashboard'].middlewares, ['ol-api-auth']);
  assert.equal(out.http.routers['ol-dashboard'].service, 'api@internal');
  assert.match(out.http.routers['ol-dashboard'].rule, /PathPrefix\(`\/dashboard`\)/);
  assert.deepEqual(out.http.routers['ol-dashboard-root'].middlewares, ['ol-api-auth', 'ol-dash-root']);
  assert.ok(out.http.middlewares['ol-dash-root'].redirectRegex);
  assert.deepEqual(out.http.services['ol-adguard-home-a1-ui'].loadBalancer.servers, [{ url: 'http://10.0.0.5:3000' }]);
  assert.deepEqual(out.http.routers['ol-adguard-home-a1-ui-redirect'].middlewares, ['ol-https']);
  assert.deepEqual(skipped.map((s) => s.reason).sort(), ['unreachable_host']);
  assert.ok(!JSON.stringify(out).includes(PASSWORD));
});

test('rendu : un middleware disparu écarte la route au lieu de l\'ouvrir', () => {
  const cfg = normConfig(config());
  const objects = [normObject('service', { name: 's', urls: ['http://10.0.0.9:80'] }), normObject('router', { name: 'r', hosts: ['x.home.lan'], service: 's', middlewares: ['auth'] })];
  const { config: out, skipped } = renderDynamic(cfg, objects, [exposure({ middlewares: ['auth'] })]);
  assert.ok(!out.http.routers.r && !out.http.routers['ol-adguard-home-a1-ui']);
  assert.deepEqual(skipped.map((s) => s.reason), ['missing_middleware', 'missing_middleware']);
});

test('ACME DNS : le jeton n\'est pas dans la configuration statique', () => {
  const cfg = normConfig(config({ acmeChallenge: 'dns', acmeEmail: 'a@b.fr', dnsProvider: 'cloudflare', dnsToken: 'tok-secret-123456' }));
  const stat = renderStatic(cfg, '/etc/traefik');
  assert.equal(stat.certificatesResolvers.le.acme.dnsChallenge.provider, 'cloudflare');
  assert.ok(!JSON.stringify(stat).includes('tok-secret'));
});

test('réconciliation : n\'installe pas, ne change pas de cible, idempotente', async () => {
  const { service, calls, list } = setup();
  assert.equal((await service.apply(inst(), { onlyIfChanged: true })).installed, false);
  assert.equal(calls.length, 0);
  await service.apply(inst(), { force: true });
  assert.equal(calls[0].recreate, true);
  assert.equal((await service.apply(inst(), { onlyIfChanged: true })).changed, false);
  assert.equal((await service.apply(inst({ hostRef: 'autre' }), { onlyIfChanged: true })).changed, false);
  list.length = 0;
  assert.equal((await service.apply(inst(), { onlyIfChanged: true })).changed, true);
  assert.equal(calls.at(-1).recreate, false);
  await assert.rejects(service.logs(inst({ hostRef: 'autre' })), { code: 'NOT_INSTALLED' });
});

test('retour arrière : Traefik muet après modification → dernier fichier sain remis', async () => {
  let ok = true;
  const { service, calls, events, list } = setup({ healthy: () => ok });
  await service.apply(inst(), { force: true });
  const good = calls[0].files.dynamic.content;
  ok = false; list.length = 0;
  await assert.rejects(service.apply(inst(), { onlyIfChanged: true }), { code: 'API_UNREACHABLE' });
  assert.equal(calls.at(-1).files.dynamic.content, good);
  assert.equal(events.at(-1).type, 'traefik.apply_failed');
  assert.equal((await service.health(inst())).status, 'down');
});

test('objets : hash jamais renvoyé, suppression d\'un objet utilisé refusée', async () => {
  const { service } = setup();
  const saved = await service.saveObject(inst(), 'middleware', { name: 'auth', type: 'basicAuth', options: { username: 'bob', password: 'mot-de-passe-long' } });
  assert.deepEqual(saved.spec.options, { username: 'bob' });
  await service.saveObject(inst(), 'service', { name: 's', urls: ['http://10.0.0.9'] });
  await service.saveObject(inst(), 'router', { name: 'r', hosts: ['x.lan'], service: 's', middlewares: ['auth'] });
  await assert.rejects(service.deleteObject(inst(), 'middleware', 'auth'), { code: 'IN_USE' });
  await service.deleteObject(inst(), 'router', 'r');
  await service.deleteObject(inst(), 'middleware', 'auth');
});

test('script natif : syntaxe shell valide', async () => {
  const { execFileSync } = await import('node:child_process');
  execFileSync('sh', ['-n'], { input: installScript('3.5.0') });
});

test('manifeste valide contre le schéma', async () => {
  const read = async (p) => JSON.parse(await readFile(new URL(p, import.meta.url), 'utf8'));
  const v = new Ajv({ allErrors: true, strict: false }).compile(await read('../../shared/schemas/module.schema.json'));
  assert.ok(v(await read('../../../modules-pro/traefik/module.json')), JSON.stringify(v.errors));
});

test('TCP/UDP : un port d\'écoute dédié, conflits écartés, service recréé', async () => {
  const cfg = normConfig(config());
  const r = renderDynamic(cfg, [], [exposure({ exposeId: 'db', protocol: 'tcp', port: 5432 }), exposure({ exposeId: 'dns', protocol: 'udp', port: 53 }), exposure({ instanceId: 'a2', protocol: 'tcp', port: 443 })]);
  assert.deepEqual(r.ports, [{ proto: 'udp', port: 53 }, { proto: 'tcp', port: 5432 }]);
  assert.deepEqual(r.skipped.map((s) => s.reason), ['port_conflict']);
  assert.equal(r.config.tcp.routers['ol-adguard-home-a1-db'].rule, 'HostSNI(`*`)');
  assert.deepEqual(r.config.udp.services['ol-adguard-home-a1-dns'].loadBalancer.servers, [{ address: '10.0.0.5:53' }]);
  assert.equal(renderStatic(cfg, '/d', r.ports).entryPoints['udp-53'].address, ':53/udp');

  const { service, calls, list } = setup();
  await service.apply(inst(), { force: true });
  list.push(exposure({ exposeId: 'db', protocol: 'tcp', port: 5432 }));
  await service.apply(inst(), { onlyIfChanged: true });
  assert.equal(calls.at(-1).recreate, true);
});

test('retour arrière après recréation : ancienne configuration statique remise', async () => {
  let ok = true;
  const { service, calls, list } = setup({ healthy: () => ok });
  await service.apply(inst(), { force: true });
  const good = calls[0].files.static.content;
  ok = false; list.push(exposure({ exposeId: 'db', protocol: 'tcp', port: 5432 }));
  await assert.rejects(service.apply(inst(), { onlyIfChanged: true }), { code: 'API_UNREACHABLE' });
  assert.equal(calls.at(-1).recreate, true);
  assert.equal(calls.at(-1).files.static.content, good);
});

test('certificats ACME : alerte une seule fois sous 14 jours', async () => {
  let at = Date.parse('2027-01-01T00:00:00Z');
  const { service, events } = setup({ now: () => at, net: { resolve: async (h) => h, tlsCert: async () => ({ validTo: '2027-01-05T00:00:00Z' }) } });
  const i = inst({ acmeChallenge: 'http', acmeEmail: 'a@b.fr' });
  await service.apply(i, { force: true });
  await service.health(i);
  at += 7 * 3600_000;
  await service.health(i);
  assert.equal(events.filter((e) => e.type === 'traefik.cert_expiring').length, 1);
  assert.equal((await service.status(i)).certs[0].host, 'adguard-maison.home.lan');
});

const ext = (over = {}) => ({ mode: 'external', apiUrl: 'https://traefik.lan/', apiUser: 'admin', apiPassword: 'x', publishVia: 'ssh', hostRef: 'h1', dynamicDir: '/etc/traefik/dynamic', baseDomain: 'home.lan', ...over });

test('Traefik existant : entrées hostiles refusées', () => {
  assert.equal(normConfig(ext()).apiUrl, 'https://traefik.lan');
  assert.throws(() => normConfig(ext({ apiUrl: 'http://u:p@traefik.lan' })), { field: 'apiUrl' });
  assert.throws(() => normConfig(ext({ apiUrl: 'file:///etc/passwd' })), { field: 'apiUrl' });
  assert.throws(() => normConfig(ext({ dynamicDir: "/etc/x';rm -rf /;'" })), { field: 'dynamicDir' });
  assert.throws(() => normConfig(ext({ dynamicDir: '/etc/../root' })), { field: 'dynamicDir' });
  assert.throws(() => normConfig(ext({ publishVia: 'docker', containerName: '-x y' })), { field: 'containerName' });
  assert.equal(normConfig(ext({ publishVia: 'none', hostRef: '', dynamicDir: '' })).publishVia, 'none');
});

test('Traefik existant : noms préfixés, pas de routeur d\'API, TCP écarté', () => {
  const cfg = { ...normConfig(ext()), instanceId: 'i1' };
  const objects = [normObject('service', { name: 's', urls: ['http://10.0.0.9:80'] }), normObject('router', { name: 'r', hosts: ['x.home.lan'], service: 's' })];
  const { config: out, skipped } = renderDynamic(cfg, objects, [exposure({ instanceId: 'a2', protocol: 'tcp' })]);
  assert.deepEqual(Object.keys(out.http.routers).sort(), ['ol-m-r', 'ol-m-r-redirect']);
  assert.equal(out.http.routers['ol-m-r'].service, 'ol-m-s');
  assert.ok(out.http.middlewares['ol-i1-https']);
  assert.ok(!out.tcp);
  assert.deepEqual(skipped.map((s) => s.reason), ['stream_unsupported']);
  assert.ok(!('routers' in renderDynamic(cfg).config.http));
});

function externalSetup({ read = true } = {}) {
  const calls = [];
  const state = { read };
  const target = { apply: async (_c, _i, cfg) => calls.push(['apply', cfg.dynamicDir]), uninstall: async (_c, _i, loc) => calls.push(['uninstall', loc.dynamicDir]) };
  const rest = { request: async ({ url }) => (url.includes('/middlewares/') && !state.read ? { ok: false, status: 404 } : { ok: true, status: 200, body: url.includes('overview') ? { http: { routers: { total: 3 } } } : [] }) };
  const ctx = { db: memoryDb(), exposure: { list: async () => [] }, events: { emit: () => {} }, connectors: { rest } };
  return { service: createService(ctx, { targets: { external: target }, sleep: async () => {} }), calls, state };
}

test('Traefik existant : dossier non lu → fichier retiré', async () => {
  const { service, calls } = externalSetup({ read: false });
  await assert.rejects(service.apply({ id: 'i1', config: ext() }, { force: true }), { code: 'DIR_NOT_WATCHED' });
  assert.deepEqual(calls.map((c) => c[0]), ['apply', 'uninstall']);
});

test('Traefik existant : la réconciliation ne publie ni ne déplace jamais', async () => {
  const { service, calls } = externalSetup();
  const inst = { id: 'i1', config: ext() };
  await service.apply(inst, { onlyIfChanged: true });
  assert.equal(calls.length, 0);
  await service.apply(inst, { force: true });
  await service.apply({ id: 'i1', config: ext({ dynamicDir: '/srv/other' }) }, { onlyIfChanged: true });
  assert.equal(calls.length, 1);
  await service.apply({ id: 'i1', config: ext({ dynamicDir: '/srv/other' }) }, { force: true });
  assert.deepEqual(calls.slice(1), [['apply', '/srv/other'], ['uninstall', '/etc/traefik/dynamic']]);
});

test('Traefik existant : surveillance sans publication', async () => {
  const { service, calls } = externalSetup();
  const inst = { id: 'i1', config: ext({ publishVia: 'none' }) };
  assert.deepEqual(await service.health(inst), { status: 'ok' });
  assert.equal((await service.status(inst)).health.routers, 3);
  await assert.rejects(service.apply(inst, { force: true }), { code: 'PUBLISH_DISABLED' });
  assert.equal(calls.length, 0);
});

test('domaines multiples : choix par exposition, domaine inconnu écarté', () => {
  const cfg = { ...normConfig(config({ extraDomains: 'Lab.Example.org, lab.example.org, home.lan' })), instanceId: 'i1' };
  assert.deepEqual(cfg.extraDomains, ['lab.example.org']);
  const { published, skipped } = renderDynamic(cfg, [], [
    exposure({ instanceName: 'Plex', exposeId: 'ui' }),
    exposure({ instanceId: 'a2', instanceName: 'Autre', domain: 'lab.example.org' }),
    exposure({ instanceId: 'a3', instanceName: 'Intrus', domain: 'evil.example.net' }),
  ]);
  assert.deepEqual(published.map((p) => p.url).sort(), ['https://autre.lab.example.org', 'https://plex.home.lan']);
  assert.deepEqual(skipped.map((s) => s.reason), ['unknown_domain']);
  assert.throws(() => normConfig(config({ extraDomains: 'a`b' })), { field: 'extraDomains' });
});
