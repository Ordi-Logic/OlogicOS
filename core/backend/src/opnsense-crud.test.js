// CRUD des plugins OPNsense (crud.js, acme.js…) : face à un faux client { get, post } qui enregistre les appels.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildFrom, flatten, fromApi, checkResult, f, MASK } from '../../../modules-homelab/opnsense/backend/crud.js';
import * as Acme from '../../../modules-homelab/opnsense/backend/acme.js';

const U1 = '11111111-2222-3333-4444-555555555555';
const U2 = '22222222-2222-3333-4444-555555555555';
const fake = (handler) => {
  const calls = [];
  return { calls, get: async (p) => { calls.push({ m: 'GET', p }); return handler('GET', p); }, post: async (p, b) => { calls.push({ m: 'POST', p, b }); return handler('POST', p, b); } };
};

test('crud : validation stricte avant tout appel, clés inconnues et injections refusées', () => {
  const spec = { name: f.name({ req: true }), port: f.int(1, 65535), on: f.bool({ def: true }), ids: f.uuids(), pw: f.secret() };
  assert.deepEqual(buildFrom(spec, { name: 'a', port: 443 }, { create: true }), { name: 'a', port: '443', on: '1' });
  assert.throws(() => buildFrom(spec, { port: 1 }, { create: true }), { code: 'invalid_input' }); // champ requis
  assert.throws(() => buildFrom(spec, { name: 'a', extra: 1 }), { code: 'invalid_input' });
  assert.throws(() => buildFrom(spec, { name: 'a', port: 70000 }), { code: 'invalid_input' });
  assert.throws(() => buildFrom(spec, { name: 'a\nb' }), { code: 'invalid_input' });
  assert.throws(() => buildFrom(spec, { name: 'a', ids: ['x'] }), { code: 'invalid_input' });
  assert.throws(() => buildFrom(spec, { name: 'a', on: 'yes' }), { code: 'invalid_input' });
  assert.throws(() => buildFrom(spec, JSON.parse('{"__proto__":{"x":1},"name":"a"}')), { code: 'invalid_input' });
  assert.deepEqual(buildFrom(spec, { ids: [U1, U2] }), { ids: `${U1},${U2}` });
  // secret vide ou masqué = inchangé (omis) ; modifié = envoyé
  assert.deepEqual(buildFrom(spec, { name: 'a', pw: MASK }), { name: 'a' });
  assert.deepEqual(buildFrom(spec, { name: 'a', pw: '' }), { name: 'a' });
  assert.deepEqual(buildFrom(spec, { pw: 'nouveau' }), { pw: 'nouveau' });
  assert.throws(() => buildFrom(spec, {}), { code: 'invalid_input' }); // mise à jour vide
});

test('crud : flatten, fromApi (secrets masqués) et checkResult (422 sans valeurs saisies)', () => {
  const flat = flatten({ name: 'x', ca: { letsencrypt: { value: 'LE', selected: 1 }, zerossl: { value: 'Z', selected: 0 } }, ids: { [U1]: { value: 'a', selected: 1 }, [U2]: { value: 'b', selected: 1 } } });
  assert.deepEqual(flat, { name: 'x', ca: 'letsencrypt', ids: `${U1},${U2}` });
  const spec = { name: f.name(), ids: f.uuids(), pw: f.secret(), ok: f.bool(), kl: f.enum(['4096'], { map: { 4096: 'key_4096' } }) };
  assert.deepEqual(fromApi(spec, { name: 'x', ids: `${U1},${U2}`, pw: 'TOPSECRET', ok: '1', kl: 'key_4096' }), { name: 'x', ids: [U1, U2], pw: MASK, ok: true, kl: '4096' });
  assert.deepEqual(fromApi(spec, { pw: '' }).pw, '');
  assert.equal(checkResult({ result: 'saved' }).result, 'saved');
  try { checkResult({ result: 'failed', validations: { 'server.address': 'Adresse invalide\n', 'server.port': ['Hors plage'] } }); assert.fail(); }
  catch (e) { assert.equal(e.code, 'VALIDATION'); assert.deepEqual(e.fields, ['address: Adresse invalide ', 'port: Hors plage']); }
});

test('ACME : création de compte / certificat, chemins de repli, clone, IN_USE, secrets DNS', async () => {
  // Plugin « ancien » : seules les variantes searchAccount/addAccount existent.
  const api = fake((m, p, b) => {
    if (p === 'acmeclient/accounts/addAccount') return { result: 'saved', uuid: U1 };
    if (p === 'acmeclient/certificates/searchCertificate') return { rows: [{ uuid: U2, account: U1 }] };
    if (p === `acmeclient/certificates/getCertificate/${U2}`) return { certificate: { name: 'a.example.org', account: { [U1]: { value: 'acc', selected: 1 } } } };
    throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
  });
  assert.deepEqual(await Acme.ENT.accounts.create(api, { name: 'le', email: 'a@example.org' }), { uuid: U1 });
  const add = api.calls.find((c) => c.p === 'acmeclient/accounts/addAccount');
  assert.deepEqual(add.b, { account: { enabled: '1', name: 'le', email: 'a@example.org', ca: 'letsencrypt' } });
  const newer = fake((m, p) => { if (p === 'acmeclient/accounts/add') return { result: 'saved', uuid: U2 }; throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' }); });
  assert.deepEqual(await Acme.ENT.accounts.create(newer, { name: 'le', email: 'a@example.org' }), { uuid: U2 }); // repli sur la variante courte
  await assert.rejects(Acme.ENT.accounts.remove(api, U1), { code: 'IN_USE' }); // référencé par un certificat
  assert.ok(!api.calls.some((c) => /delAccount|accounts\/del/.test(c.p)));
  await assert.rejects(Acme.ENT.accounts.create(api, { name: 'x', email: 'pas-un-mail' }), { code: 'invalid_input' });
});

test('ACME : certificat → champs OPNsense, longueur de clé mappée, émission lancée sans bloquer sur échec', async () => {
  const sign = [];
  const api = fake((m, p, b) => {
    if (p === 'acmeclient/certificates/addCertificate') return { result: 'saved', uuid: U2 };
    if (/sign/.test(p)) { sign.push(p); throw Object.assign(new Error('x'), { code: 'http_500' }); }
    throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
  });
  const r = await Acme.createCertificate(api, { commonName: '*.example.org', altNames: ['example.org'], account: U1, validationMethod: U2, keyLength: 'ec-256', ocsp: true, restartActions: [U1], renewInterval: 60 });
  assert.deepEqual(r, { uuid: U2, started: false, code: 'http_500' }); // créé, émission relançable
  const body = api.calls.find((c) => c.p === 'acmeclient/certificates/addCertificate').b.certificate;
  assert.equal(body.name, '*.example.org'); assert.equal(body.keyLength, 'key_ec256'); assert.equal(body.altNames, 'example.org'); assert.equal(body.ocsp, '1'); assert.equal(body.autoRenewal, '1');
  await assert.rejects(Acme.createCertificate(api, { commonName: 'a b', account: U1, validationMethod: U2 }), { code: 'invalid_input' });
  await assert.rejects(Acme.createCertificate(api, { commonName: 'a.org', account: 'x', validationMethod: U2 }), { code: 'invalid_input' });
});

test('ACME : validation DNS-01 — secrets jamais relus, champs d\'un autre fournisseur refusés', async () => {
  const api = fake((m, p) => {
    if (p === 'acmeclient/validations/addValidation') return { result: 'saved', uuid: U1 };
    if (p === `acmeclient/validations/getValidation/${U1}`) return { validation: { name: 'cf', method: { dns01: { value: 'DNS', selected: 1 } }, dns_service: { dns_cf: { value: 'CF', selected: 1 } }, dns_cf_token: 'SUPERTOKEN', dns_cf_email: 'a@b.c' } };
    throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
  });
  await Acme.ENT.validations.create(api, { name: 'cf', method: 'dns01', dns_service: 'dns_cf', dns_cf_token: 'SUPERTOKEN' });
  const sent = api.calls.find((c) => c.p.endsWith('addValidation')).b.validation;
  assert.equal(sent.dns_cf_token, 'SUPERTOKEN'); assert.equal(sent.dns_service, 'dns_cf');
  await assert.rejects(Acme.ENT.validations.create(api, { name: 'x', method: 'dns01', dns_service: 'dns_cf', dns_ovh_app_secret: 'zz' }), { code: 'invalid_input' });
  await assert.rejects(Acme.ENT.validations.create(api, { name: 'x', method: 'dns01', dns_service: 'dns_inconnu' }), { code: 'invalid_input' });
  const got = await Acme.ENT.validations.get(api, U1);
  assert.equal(got.values.dns_cf_token, MASK); assert.equal(got.values.dns_cf_email, 'a@b.c');
  assert.ok(!JSON.stringify(got).includes('SUPERTOKEN'));
});

// ── HAProxy ───────────────────────────────────────────────────────────────────────────
import * as Haproxy from '../../../modules-homelab/opnsense/backend/haproxy.js';

const FE = '99999999-2222-3333-4444-555555555555';
const mk = (n) => `${String(n).padStart(8, '0')}-2222-3333-4444-555555555555`;

/** Faux HAProxy avec état : add* crée un uuid, del* le retire, setFrontend met à jour linkedActions. */
function fakeHaproxy({ configtest = 'Configuration file is valid', failOn, rows = {} } = {}) {
  let n = 0; const store = {}; const log = [];
  const api = {
    log,
    get: async (p) => {
      log.push(`GET ${p}`);
      if (p === 'haproxy/service/configtest') return { result: configtest };
      if (p === `haproxy/settings/getFrontend/${FE}`) return { frontend: { name: 'fe', linkedActions: { [mk(500)]: { value: 'old', selected: 1 } } } };
      throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
    },
    post: async (p, b) => {
      log.push(`POST ${p}`);
      let m;
      if (p === 'haproxy/service/reconfigure') return { status: 'ok' };
      if ((m = /^haproxy\/settings\/search(Servers|Backends|Acls|Actions)$/.exec(p))) return { rows: rows[m[1]] ?? [] };
      if ((m = /^haproxy\/settings\/add(Server|Backend|Acl|Action)$/.exec(p))) {
        if (failOn === m[1]) return { result: 'failed', validations: { [`${m[1].toLowerCase()}.name`]: 'refusé' } };
        n += 1; store[mk(n)] = { kind: m[1], body: b }; return { result: 'saved', uuid: mk(n) };
      }
      if ((m = /^haproxy\/settings\/del(Server|Backend|Acl|Action)\/(.+)$/.exec(p))) { delete store[m[2]]; return { result: 'deleted' }; }
      if (p === `haproxy/settings/setFrontend/${FE}`) { store.fe = b; if (failOn === 'Frontend') return { result: 'failed', validations: { 'frontend.linkedActions': 'x' } }; return { result: 'saved' }; }
      throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
    },
  };
  return { api, store, log };
}

test('HAProxy publish : crée server → backend → ACL → règle, lie au frontend en gardant les règles existantes, puis configtest AVANT reconfigure', async () => {
  const { api, store, log } = fakeHaproxy();
  const r = await Haproxy.publishService(api, { domain: 'App.Example.org', backendIp: '10.0.0.5', backendPort: 8080, frontendUuid: FE, sslEnabled: false });
  assert.equal(r.applied, true);
  const order = log.filter((l) => /\/add|setFrontend|configtest|reconfigure/.test(l));
  assert.deepEqual(order, ['POST haproxy/settings/addServer', 'POST haproxy/settings/addBackend', 'POST haproxy/settings/addAcl', 'POST haproxy/settings/addAction', `POST haproxy/settings/setFrontend/${FE}`, 'GET haproxy/service/configtest', 'POST haproxy/service/reconfigure']);
  assert.deepEqual(store[r.created.server].body.server.address, '10.0.0.5');
  assert.equal(store[r.created.acl].body.acl.hdr, 'app.example.org'); // valeur portée par le champ de l'expression
  assert.equal(store[r.created.action].body.action.useBackend, r.created.backend);
  assert.deepEqual(store[r.created.backend].body.backend.linkedServers, r.created.server);
  assert.equal(store.fe.frontend.linkedActions, `${mk(500)},${r.created.action}`);
});

test('HAProxy publish : configtest invalide ⇒ rollback complet, frontend restauré, reconfigure jamais appelé', async () => {
  const { api, store, log } = fakeHaproxy({ configtest: '[ALERT] parsing error' });
  await assert.rejects(Haproxy.publishService(api, { domain: 'a.example.org', backendIp: '10.0.0.5', backendPort: 80, frontendUuid: FE }), (e) => e.code === 'CONFIGTEST_FAILED' && /ALERT/.test(e.detail));
  assert.ok(!log.includes('POST haproxy/service/reconfigure'));
  assert.deepEqual(Object.keys(store).filter((k) => k !== 'fe'), []); // tous les objets créés ont été supprimés
  assert.equal(store.fe.frontend.linkedActions, mk(500)); // règles d'origine rétablies
});

test('HAProxy publish : échec à chaque étape ⇒ rollback des étapes précédentes, validations OPNsense remontées', async () => {
  for (const step of ['Server', 'Backend', 'Acl', 'Action', 'Frontend']) {
    const { api, store, log } = fakeHaproxy({ failOn: step });
    await assert.rejects(Haproxy.publishService(api, { domain: 'a.example.org', backendIp: '10.0.0.5', backendPort: 80, frontendUuid: FE }), { code: 'VALIDATION' }, step);
    assert.deepEqual(Object.keys(store).filter((k) => k !== 'fe'), [], step);
    assert.ok(!log.includes('POST haproxy/service/reconfigure'), step);
  }
});

test('HAProxy publish : entrées invalides refusées avant toute écriture ; doublon ⇒ EXISTS ; CRUD servers validé', async () => {
  const bads = [{ domain: '*.example.org' }, { domain: 'a b' }, { backendIp: '10.0.0.1/../x' }, { backendPort: 70000 }, { frontendUuid: 'x' }, { extra: 1 }, { acme: 'oui' }];
  for (const bad of bads) {
    const { api, log } = fakeHaproxy();
    await assert.rejects(Haproxy.publishService(api, { domain: 'a.example.org', backendIp: '10.0.0.5', backendPort: 80, frontendUuid: FE, ...bad }), { code: 'invalid_input' }, JSON.stringify(bad));
    assert.ok(!log.some((l) => /add|set|configtest/.test(l)), JSON.stringify(bad));
  }
  const dup = fakeHaproxy({ rows: { Servers: [{ uuid: mk(7), name: 'ologicos-a.example.org' }] } });
  await assert.rejects(Haproxy.publishService(dup.api, { domain: 'a.example.org', backendIp: '10.0.0.5', backendPort: 80, frontendUuid: FE }), { code: 'EXISTS' });
  assert.ok(!dup.log.some((l) => /\/add/.test(l)));
  await assert.rejects(Haproxy.ENT.servers.create(fakeHaproxy().api, { name: 'x', address: 'h', port: 0 }), { code: 'invalid_input' });
  await assert.rejects(Haproxy.ENT.acls.create(fakeHaproxy().api, { name: 'x', expression: 'name', value: 'z' }), { code: 'invalid_input' }); // l'expression ne peut pas écraser un autre champ
  await assert.rejects(Haproxy.ENT.acls.create(fakeHaproxy().api, { name: 'x', expression: 'hdr' }), { code: 'invalid_input' });
});

test('HAProxy : suppression d\'un real server membre d\'un backend ⇒ IN_USE sans appel del', async () => {
  const S = mk(11); const B = mk(12);
  const log = [];
  const api = {
    get: async (p) => { if (p === `haproxy/settings/getBackend/${B}`) return { backend: { name: 'b', linkedServers: { [S]: { value: 's', selected: 1 } } } }; throw Object.assign(new Error('x'), { code: 'NOT_FOUND' }); },
    post: async (p) => { log.push(p); if (p === 'haproxy/settings/searchBackends') return { rows: [{ uuid: B }] }; return { result: 'deleted' }; },
  };
  await assert.rejects(Haproxy.ENT.servers.remove(api, S), { code: 'IN_USE' });
  assert.ok(!log.some((p) => /delServer/.test(p)));
  assert.deepEqual(await Haproxy.ENT.servers.remove(api, mk(13)), { uuid: mk(13), deleted: true });
});

// ── Nginx ─────────────────────────────────────────────────────────────────────────────
import * as Nginx from '../../../modules-homelab/opnsense/backend/nginx.js';

/** Faux Nginx avec état ; `running` pilote la réponse de service/status après reconfigure. */
function fakeNginx({ running = true, configtest = 'nginx: configuration file test is successful', seed = {} } = {}) {
  let n = 100; const store = { ...seed }; const log = [];
  const KEYS = { httpserver: 'httpserver', location: 'location', upstream: 'upstream', upstreamserver: 'upstream_server' };
  const api = {
    log, store,
    get: async (p) => {
      log.push(`GET ${p}`);
      let m;
      if (p === 'nginx/service/configtest') return { result: configtest };
      if (p === 'nginx/service/status') return { status: running ? 'nginx is running as pid 1' : 'nginx is not running' };
      if ((m = /^nginx\/settings\/get(\w+)\/(.+)$/.exec(p)) && store[m[2]]) return { [KEYS[m[1].toLowerCase()]]: store[m[2]].body };
      throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
    },
    post: async (p, b) => {
      log.push(`POST ${p}`);
      let m;
      if (p === 'nginx/service/reconfigure') return { status: 'ok' };
      if ((m = /^nginx\/settings\/search(\w+)$/.exec(p))) {
        const kind = m[1].toLowerCase();
        return { rows: Object.entries(store).filter(([, v]) => v.kind === kind).map(([uuid, v]) => ({ uuid, ...v.body })) };
      }
      if ((m = /^nginx\/settings\/add(\w+)$/.exec(p))) { n += 1; const uuid = mk(n); store[uuid] = { kind: m[1].toLowerCase(), body: Object.values(b)[0] }; return { result: 'saved', uuid }; }
      if ((m = /^nginx\/settings\/set(\w+)\/(.+)$/.exec(p))) { store[m[2]].body = { ...store[m[2]].body, ...Object.values(b)[0] }; return { result: 'saved' }; }
      if ((m = /^nginx\/settings\/del(\w+)\/(.+)$/.exec(p))) { delete store[m[2]]; return { result: 'deleted' }; }
      throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
    },
  };
  return api;
}

test('Nginx apply : reconfigure puis confirmation que le démon tourne, sinon NGINX_NOT_RUNNING', async () => {
  assert.deepEqual(await Nginx.applyNginx(fakeNginx()), { applied: true, validated: true, status: 'running' });
  await assert.rejects(Nginx.applyNginx(fakeNginx({ running: false })), (e) => e.code === 'NGINX_NOT_RUNNING' && e.detail === 'stopped');
  const bad = fakeNginx({ configtest: 'nginx: [emerg] unexpected "}"' });
  await assert.rejects(Nginx.applyNginx(bad), { code: 'CONFIGTEST_FAILED' });
  assert.ok(!bad.log.includes('POST nginx/service/reconfigure'));
});

test('Nginx upsert : crée upstream server + upstream + location + serveur HTTPS, idempotent, websocket et certificat', async () => {
  const api = fakeNginx();
  const r = await Nginx.upsertServer(api, { domain: 'cloud.example.org', upstreamIp: '10.0.0.9', upstreamPort: 8080, certUuid: 'abcdef0123456', enableWebsocket: true });
  assert.equal(r.applied, true); assert.equal(r.created, 4);
  const loc = Object.values(api.store).find((v) => v.kind === 'location').body;
  assert.equal(loc.websocket, '1'); assert.equal(loc.matchtype, ''); assert.equal(loc.urlpattern, '/');
  const srv = Object.values(api.store).find((v) => v.kind === 'httpserver').body;
  assert.equal(srv.servername, 'cloud.example.org'); assert.equal(srv.certificate, 'abcdef0123456'); assert.equal(srv.https_only, '1'); assert.equal(srv.listen_https_address, '443');
  // 2e appel : mise à jour (aucun doublon), l'ancien upstream server est modifié
  const r2 = await Nginx.upsertServer(api, { domain: 'cloud.example.org', upstreamIp: '10.0.0.10', upstreamPort: 9090 });
  assert.equal(r2.created, 0);
  assert.equal(Object.values(api.store).filter((v) => v.kind === 'httpserver').length, 1);
  assert.equal(Object.values(api.store).find((v) => v.kind === 'upstreamserver').body.server, '10.0.0.10');
});

test('Nginx upsert : démon arrêté après reconfigure ⇒ rollback (créés supprimés, modifiés rétablis), entrées invalides refusées', async () => {
  const down = fakeNginx({ running: false });
  await assert.rejects(Nginx.upsertServer(down, { domain: 'a.example.org', upstreamIp: '10.0.0.9', upstreamPort: 80 }), { code: 'NGINX_NOT_RUNNING' });
  assert.equal(Object.keys(down.store).length, 0);
  assert.ok(down.log.filter((l) => l === 'POST nginx/service/reconfigure').length >= 2); // relance après rollback
  for (const bad of [{ domain: '*.example.org' }, { domain: 'a b' }, { upstreamIp: 'x/../y' }, { upstreamPort: 0 }, { certUuid: '../x' }, { enableWebsocket: 'oui' }, { extra: 1 }]) {
    const api = fakeNginx();
    await assert.rejects(Nginx.upsertServer(api, { domain: 'a.example.org', upstreamIp: '10.0.0.9', upstreamPort: 80, ...bad }), { code: 'invalid_input' }, JSON.stringify(bad));
    assert.ok(!api.log.some((l) => /add|set|reconfigure/.test(l)));
  }
});

test('Nginx CRUD : validation (pattern d\'URL sans injection de directive), IN_USE, champs ignorés par la version signalés', async () => {
  const api = fakeNginx();
  await assert.rejects(Nginx.ENT.locations.create(api, { description: 'x', urlpattern: '/; return 200' }), { code: 'invalid_input' });
  await assert.rejects(Nginx.ENT.locations.create(api, { description: 'x', urlpattern: '/', client_max_body_size: '10 M' }), { code: 'invalid_input' });
  await assert.rejects(Nginx.ENT.locations.create(api, { description: 'x', urlpattern: '/', matchtype: 'weird' }), { code: 'invalid_input' });
  const l = await Nginx.ENT.locations.create(api, { description: 'x', urlpattern: '~* \\.php$'.replace(' ', ''), matchtype: 'regex_ci', client_max_body_size: '512M' }, { verify: true });
  assert.deepEqual(l.ignored, undefined); // tous les champs envoyés existent dans la fiche relue
  api.store[l.uuid].body = { description: 'x', urlpattern: '/' }; // simule une version du plugin sans ces champs
  const u = await Nginx.ENT.locations.update(api, l.uuid, { client_max_body_size: '1G' }, { verify: true });
  assert.equal(u.ignored, undefined); // le faux fusionne le corps : champ présent après set
  assert.deepEqual(await Nginx.ENT.locations.ignoredFields(api, l.uuid, { description: 'x', champ_inconnu: '1' }), ['champ_inconnu']);
  const srv = await Nginx.ENT.httpServers.create(api, { servername: ['a.example.org'], locations: [l.uuid] });
  await assert.rejects(Nginx.ENT.locations.remove(api, l.uuid), { code: 'IN_USE' });
  await Nginx.ENT.httpServers.remove(api, srv.uuid);
  assert.deepEqual(await Nginx.ENT.locations.remove(api, l.uuid), { uuid: l.uuid, deleted: true });
});
