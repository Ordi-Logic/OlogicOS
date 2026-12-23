// Module voip-ms : chargé par le loader réel, face à un faux VoIP.ms (connecteur REST substitué) et une base en mémoire.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildServer } from '../../../core/backend/src/server.js';
import { loadConfig } from '../../../core/backend/src/config/env.js';
import { createCrypto } from '../../../core/backend/src/crypto/index.js';
import { hashPassword } from '../../../core/backend/src/auth/password.js';
import { memoryRepos } from '../../../core/backend/src/test-helpers.js';
import * as S from '../backend/sms.js';
import * as C from '../backend/collect.js';
import { mapStatus, setThrottle } from '../backend/client.js';

setThrottle(0);
const ROOT = 'root-key-0123456789-abcdefghij';
const PASS = 'VOIPMS-very-secret-api-pass';
const HOOK = 'hook-token-0123456789abcdef';
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

// ── Base Mongo minimale en mémoire (find/sort/limit, $lt, upsert + $setOnInsert) ─────────────────────────
function fakeDb() {
  const cols = new Map();
  const cmp = (d, k, v) => {
    if (v && typeof v === 'object' && !(v instanceof Date)) return ('$lt' in v ? d[k] < v.$lt : true) && ('$gte' in v ? d[k] >= v.$gte : true);
    return d[k] instanceof Date && v instanceof Date ? +d[k] === +v : d[k] === v;
  };
  const match = (d, f) => Object.entries(f).every(([k, v]) => cmp(d, k, v));
  const make = () => {
    const rows = [];
    return {
      rows, createIndex: async () => 'ok',
      find: (f = {}, o = {}) => {
        let r = rows.filter((d) => match(d, f));
        const [[sk, sd] = []] = Object.entries(o.sort ?? {});
        if (sk) r = [...r].sort((a, b) => ((a[sk] > b[sk]) - (a[sk] < b[sk])) * sd);
        if (o.limit) r = r.slice(0, o.limit);
        return { toArray: async () => r.map((x) => structuredClone(x)) };
      },
      findOne: async (f) => { const r = rows.find((d) => match(d, f)); return r ? structuredClone(r) : null; },
      insertOne: async (d) => { rows.push(structuredClone(d)); return {}; },
      deleteMany: async (f) => { for (let i = rows.length - 1; i >= 0; i--) if (match(rows[i], f)) rows.splice(i, 1); return {}; },
      updateMany: async () => ({}),
      updateOne: async (f, u, o = {}) => {
        let d = rows.find((x) => match(x, f));
        if (!d) {
          if (!o.upsert) return { matchedCount: 0, upsertedCount: 0 };
          d = { ...f, ...structuredClone(u.$setOnInsert ?? {}) }; rows.push(d);
          Object.assign(d, structuredClone(u.$set ?? {}));
          return { matchedCount: 0, upsertedCount: 1 };
        }
        Object.assign(d, structuredClone(u.$set ?? {}));
        return { matchedCount: 1, upsertedCount: 0 };
      },
    };
  };
  return { collection: (n) => { if (!cols.has(n)) cols.set(n, make()); return cols.get(n); }, listCollections: () => ({ toArray: async () => [] }), cols };
}

// ── Faux VoIP.ms ────────────────────────────────────────────────────────────────────────────────────────
const freshWorld = () => ({
  forced: {}, // méthode → status d'erreur JSON (HTTP 200)
  balance: { current_balance: '25.50', spent_total: '100', calls_total: '10', time_total: '60', spent_today: '0.45', calls_today: '2', time_today: '4' },
  subs: [{ account: '100000_main', description: 'PBX', protocol: 'SIP', password: 'SIP-PASSWORD-LEAK', device_type: '1' }, { account: '100000_phone', description: 'Softphone', protocol: 'SIP', password: 'x2' }],
  reg: { '100000_main': 'yes', '100000_phone': 'yes' },
  dids: [{ did: '4185550199', description: 'Principal', routing: 'account:100000_main', voicemail: '101', pop: '1', sms_enabled: '1', sms_available: '1' }, { did: '5145550123', note: 'Sans SMS', routing: 'fwd:42', pop: '2', sms_enabled: '0' }],
  sms: [{ id: '1', date: '2026-12-10 09:00:00', type: '1', did: '4185550199', contact: '5145550001', message: 'ancien' }],
  cdr: [{ date: '2026-12-12 15:00:00', callerid: '"Bob" <5145550001>', destination: '4185550199', description: '', account: '100000_main', disposition: 'NO ANSWER', duration: '00:00:00', seconds: '0', rate: '0', total: '0.0000', uniqueid: 'u1' },
    { date: '2026-12-12 16:00:00', callerid: '4185550199', destination: '5145550999', account: '100000_main', disposition: 'ANSWERED', duration: '00:01:10', seconds: '70', total: '0.0120', uniqueid: 'u2' }],
  sent: [], routed: [], calls: [], nextSms: 100,
});

function fakeRest(world) {
  return {
    async request(opts) {
      if (String(opts.url).includes('ipify')) return { status: 200, ok: true, body: { ip: '203.0.113.7' } };
      assert.equal(opts.url, 'https://voip.ms/api/v1/rest.php');
      const p = Object.fromEntries(Object.entries(opts.query ?? {}).map(([k, v]) => [k, String(v)]));
      assert.equal(opts.method, 'GET'); // VoIP.ms renvoie HTTP 500 à un POST
      world.calls.push(p);
      const out = (o) => ({ status: 200, ok: true, body: JSON.stringify(o) });
      const ok = (o = {}) => out({ status: 'success', ...o });
      if (p.api_password !== PASS || p.api_username !== 'me@example.com') return out({ status: 'invalid_credentials' });
      if (world.forced[p.method]) return out({ status: world.forced[p.method] });
      switch (p.method) {
        case 'getBalance': return ok({ balance: world.balance });
        case 'getSubAccounts': return ok({ accounts: world.subs });
        case 'getRegistrationStatus': return ok({ registered: world.reg[p.account] ?? 'no', registrations: world.reg[p.account] === 'yes' ? [{ server_hostname: 'montreal1.voip.ms', register_ip: '84.1.2.3', register_port: '5060', user_agent: '3CX 20' }] : [] });
        case 'getDIDsInfo': return ok({ dids: world.dids });
        case 'getSMS': return world.sms.length ? ok({ sms: world.sms }) : out({ status: 'no_sms' });
        case 'getCDR': return ok({ cdr: world.cdr });
        case 'sendSMS': { world.sent.push({ did: p.did, dst: p.dst, message: p.message }); const id = ++world.nextSms; return ok({ sms: id }); }
        case 'setDIDRouting': world.routed.push({ did: p.did, routing: p.routing }); return ok();
        case 'setForwarding': return ok({ forwarding: 77 });
        case 'getVoicemails': return ok({ voicemails: [{ mailbox: '101', name: 'Principale' }] });
        case 'getVoicemailMessages': return ok({ messages: [{ message_num: '1', folder: 'INBOX', callerid: '5145550001', date: '2026-12-12', duration: '00:00:12', urgent: 'no' }] });
        case 'getVoicemailMessageFile': return ok({ message: { data: Buffer.from('RIFFwav').toString('base64') } });
        default: return out({ status: 'invalid_method' });
      }
    },
  };
}

async function setup(world = freshWorld()) {
  const repos = memoryRepos();
  const pw = await hashPassword('correct-horse');
  await repos.users.create({ email: 'admin@x.io', passwordHash: pw, role: 'admin' });
  await repos.users.create({ email: 'viewer@x.io', passwordHash: pw, role: 'viewer' });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MCP_API_KEY: ROOT, SCHEDULER_ENABLED: 'false' });
  const db = fakeDb();
  const app = await buildServer({ withDb: false, repos, config, db, crypto: createCrypto({ masterKey: 'e'.repeat(64) }), connectorOverrides: { rest: fakeRest(world) } });
  await app.listen({ host: '127.0.0.1', port: 0 });
  cleanups.push(() => app.close());
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const login = async (email) => ({ authorization: `Bearer ${(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct-horse' } })).json().accessToken}` });
  const admin = await login('admin@x.io'); const viewer = await login('viewer@x.io');
  const events = [];
  app.modules.bus.onAny((e) => { if (e.moduleId === 'voip-ms') events.push(e); });
  const mk = async (name, extra = {}) => {
    const r = await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'voip-ms', name, config: { instanceName: name, apiUsername: 'me@example.com', apiPassword: PASS, defaultDid: '4185550199', lowBalanceThreshold: 10, enableSmsPolling: true, pollingIntervalSec: 30, webhookToken: HOOK, ...extra } } });
    assert.equal(r.statusCode, 201, r.body);
    return r.json();
  };
  const client = async (key = ROOT) => {
    const c = new Client({ name: 't', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
    cleanups.push(() => c.close());
    return c;
  };
  const call = (inst, method, path, headers = admin, payload) => app.inject({ method, url: `/api/modules/voip-ms/${inst.id}${path}`, headers, payload });
  return { app, repos, db, admin, viewer, mk, client, call, events, world };
}
const out = (r) => JSON.parse(r.content[0].text);
const types = (events) => events.map((e) => e.type);

test('manifeste : chargé sans erreur, outils MCP et événements nommés selon le chargeur', async () => {
  const { app } = await setup();
  const entry = app.modules.registry.get('voip-ms');
  assert.equal(entry.status, 'loaded', String(entry.error));
});

test('validation : numéros nord-américains, segments GSM-7 / UCS-2, découpage, statuts VoIP.ms', () => {
  assert.equal(S.normalizeNanp('+1 (418) 555-0199'), '4185550199'); assert.equal(S.normalizeNanp('14185550199'), '4185550199');
  for (const bad of ['123', '0185550199', '4180550199', 'abc4185550199', '41855501991', '', null, {}]) assert.throws(() => S.normalizeNanp(bad), { code: 'invalid_input' }, String(bad));
  assert.deepEqual(S.countSegments('a'.repeat(160)), { encoding: 'gsm7', length: 160, perSegment: 160, segments: 1 });
  assert.equal(S.countSegments('a'.repeat(161)).segments, 2);
  assert.deepEqual(S.countSegments('é€'.repeat(2)).encoding, 'gsm7');
  const u = S.countSegments('😀'.repeat(71)); assert.deepEqual([u.encoding, u.perSegment, u.segments, u.length], ['ucs2', 70, 2, 71]);
  const chunks = S.splitMessage('x'.repeat(350)); assert.deepEqual(chunks.map((c) => c.length), [160, 160, 30]);
  assert.equal(S.splitMessage('😀'.repeat(71))[0].length, 140); // 70 points de code (2 unités UTF-16 chacun)
  assert.throws(() => S.validateMessage('x'.repeat(1601)), { code: 'invalid_input' }); assert.throws(() => S.validateMessage('  '), { code: 'invalid_input' });
  assert.equal(S.validateRecipients(['418 555 0199', '4185550199', '5145550123']).length, 2);
  assert.throws(() => S.validateRecipients(Array.from({ length: 51 }, (_, i) => `41855${String(50000 + i).padStart(5, '0')}`)), { code: 'invalid_input' });
  // Heure de New York → UTC (EST en hiver, EDT en été)
  assert.equal(S.easternToDate('2026-12-10 09:00:00').toISOString(), '2026-12-10T14:00:00.000Z');
  assert.equal(S.easternToDate('2026-07-01 09:00:00').toISOString(), '2026-07-01T13:00:00.000Z');
  assert.equal(S.normalizeSms({ id: '5', date: '2026-12-10 09:00:00', type: '0', did: '4185550199', contact: '5145550001', message: 'Hi', col_media1: 'https://m/x.jpg', col_media2: 'javascript:1' }).media.length, 1);
  assert.equal(S.normalizeSms({ id: '../x', date: '2026-12-10 09:00:00' }), null);
  assert.equal(mapStatus('invalid_credentials'), 'AUTH'); assert.equal(mapStatus('ip_not_enabled'), 'ip_not_enabled');
  assert.equal(mapStatus('api_not_enabled'), 'api_disabled'); assert.equal(mapStatus('missing_did'), 'invalid_request'); assert.equal(mapStatus('Bad Value!'), 'api_error');
  // aucun secret dans la normalisation des sous-comptes
  assert.equal(JSON.stringify(C.parseSubAccount({ account: 'a', password: 'LEAK' })).includes('LEAK'), false);
  assert.deepEqual(C.parseRouting('account:100000_main'), { type: 'account', value: '100000_main' });
});

test('envoi groupé : pause de 500 ms entre chaque appel, segments, arrêt sur erreur fatale', async () => {
  const pauses = []; const sent = [];
  const api = { call: async (m, p) => { if (p.dst === '5145550123') { const e = new Error('x'); e.code = 'AUTH'; throw e; } sent.push(p); return { sms: sent.length }; } };
  const r = await S.sendMessages(api, { did: '4185550199', destinations: ['4185550100', '5145550123', '5145550124'], message: 'y'.repeat(200) }, { sleep: async (ms) => { pauses.push(ms); } });
  assert.deepEqual(r.map((x) => [x.dst, x.ok, x.code ?? null, x.segments]), [['4185550100', true, null, 2], ['5145550123', false, 'AUTH', 0], ['5145550124', false, 'AUTH', 0]]);
  assert.equal(sent.length, 2); assert.ok(pauses.length >= 2 && pauses.every((p) => p === 500));
});

test('collecte : snapshot, aucun secret, alertes sur transitions, SMS dédupliqués', async () => {
  const { mk, call, events, db, world, app, admin, viewer } = await setup();
  const inst = await mk('VoIP-1');
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'ok');
  const { snapshot: s } = (await call(inst, 'GET', '/latest')).json();
  assert.equal(s.balance.current, 25.5); assert.equal(s.balance.spentToday, 0.45);
  assert.deepEqual(s.counts, { sipTotal: 2, sipRegistered: 2, dids: 2, smsDids: 1 });
  assert.equal(s.sip[0].registrations[0].server, 'montreal1.voip.ms'); assert.equal(s.sip[0].registrations[0].userAgent, '3CX 20');
  assert.deepEqual(s.dids[0].routing, { type: 'account', value: '100000_main' });
  assert.equal(s.recentSms.length, 1);
  const raw = JSON.stringify([s, events.map((e) => e.payload), db.cols.get('mod_voip_ms_actions')?.rows ?? []]);
  for (const secret of [PASS, 'SIP-PASSWORD-LEAK', HOOK]) assert.equal(raw.includes(secret), false, secret);
  assert.equal((await app.inject({ method: 'GET', url: `/api/instances/${inst.id}`, headers: admin })).json().config.apiPassword, '********');
  // premier import = historique, pas de « réception »
  assert.equal(types(events).includes('voip-ms.sms.received'), false);
  assert.ok(world.calls.every((c) => c.api_password === PASS)); // secret jamais renvoyé ailleurs
  assert.equal((await call(inst, 'POST', '/refresh', viewer)).statusCode, 403);
  assert.equal((await call(inst, 'GET', '/latest', viewer)).statusCode, 200);

  // nouveau SMS entrant : un seul événement, même après plusieurs cycles (idempotent)
  world.sms.push({ id: '2', date: '2026-12-13 10:00:00', type: '1', did: '4185550199', contact: '5145550001', message: 'Panne internet ?' });
  await call(inst, 'POST', '/refresh'); await call(inst, 'POST', '/refresh');
  const recv = events.filter((e) => e.type === 'voip-ms.sms.received');
  assert.equal(recv.length, 1); assert.equal(recv[0].payload.from, '5145550001'); assert.equal(recv[0].payload.message, 'Panne internet ?'); assert.equal(recv[0].persist, false);
  assert.equal(db.cols.get('mod_voip_ms_messages').rows.length, 2);
  const conv = (await call(inst, 'GET', '/conversations')).json().conversations;
  assert.equal(conv.length, 1); assert.equal(conv[0].count, 2);
  const msgs = (await call(inst, 'GET', '/messages?contact=5145550001')).json().messages;
  assert.deepEqual(msgs.map((m) => m.id), ['1', '2']); // ordre chronologique

  // CDR : direction déduite des DIDs, manqués
  const missed = (await call(inst, 'GET', '/calls?filter=missed')).json().calls;
  assert.deepEqual(missed.map((c) => c.uniqueid), ['u1']);
  assert.equal((await call(inst, 'GET', '/calls?filter=out')).json().calls[0].uniqueid, 'u2');

  // solde bas + sous-compte désenregistré (une seule alerte par transition)
  world.balance.current_balance = '4.00'; world.reg['100000_phone'] = 'no';
  await call(inst, 'POST', '/refresh'); await call(inst, 'POST', '/refresh');
  assert.equal(types(events).filter((t) => t === 'voip-ms.balance.low').length, 1);
  const un = events.filter((e) => e.type === 'voip-ms.sip.unregistered'); assert.equal(un.length, 1); assert.equal(un[0].payload.account, '100000_phone');
  world.balance.current_balance = '30'; world.reg['100000_phone'] = 'yes';
  await call(inst, 'POST', '/refresh');
  assert.ok(types(events).includes('voip-ms.balance.recovered') && types(events).includes('voip-ms.sip.registered'));
  assert.equal((await call({ id: 'nope' }, 'GET', '/latest')).statusCode, 404);
});

test('erreurs API (HTTP 200 + status) : identifiants, IP non autorisée, API désactivée, « aucun résultat »', async () => {
  const { mk, call, events, world, app, admin, viewer } = await setup();
  const inst = await mk('VoIP-1');
  world.forced.getBalance = 'ip_not_enabled';
  let r = await call(inst, 'POST', '/refresh'); assert.equal(r.json().status, 'down'); assert.equal(r.json().snapshot.error, 'ip_not_enabled');
  assert.ok(types(events).includes('voip-ms.account.down'));
  world.forced.getBalance = 'api_not_enabled'; r = await call(inst, 'POST', '/refresh'); assert.equal(r.json().snapshot.error, 'api_disabled');
  delete world.forced.getBalance;
  r = await call(inst, 'POST', '/refresh'); assert.equal(r.json().status, 'ok'); assert.ok(types(events).includes('voip-ms.account.recovered'));
  world.forced.getSubAccounts = 'no_account'; r = await call(inst, 'POST', '/refresh'); assert.equal(r.json().status, 'ok'); // vide ≠ erreur
  delete world.forced.getSubAccounts;
  world.forced.getCDR = 'missing_date'; r = await call(inst, 'POST', '/refresh'); assert.equal(r.json().status, 'degraded'); // section indisponible
  assert.deepEqual(r.json().snapshot.unavailable, [{ section: 'cdr', code: 'invalid_request' }]);

  // test-connection : formulaire non enregistré, IP à autoriser, secret stocké protégé
  const T = (payload, headers = admin) => app.inject({ method: 'POST', url: '/api/modules/voip-ms/test-connection', headers, payload });
  const good = (await T({ apiUsername: 'me@example.com', apiPassword: PASS })).json();
  assert.deepEqual([good.ok, good.balance, good.didCount, good.smsDidCount], [true, 25.5, 2, 1]);
  assert.equal((await T({ apiUsername: 'me@example.com', apiPassword: 'wrong' })).json().error, 'AUTH');
  assert.equal((await T({ instanceId: inst.id, apiUsername: 'me@example.com', apiPassword: '********' })).json().ok, true); // secret stocké réutilisé
  assert.equal((await T({ instanceId: inst.id, apiUsername: 'autre@example.com' })).json().error, 'password_required'); // jamais vers un autre identifiant
  world.forced.getBalance = 'ip_not_enabled';
  const ip = (await T({ apiUsername: 'me@example.com', apiPassword: PASS })).json();
  assert.deepEqual([ip.ok, ip.error, ip.ip], [false, 'ip_not_enabled', '203.0.113.7']);
  assert.equal((await T({ apiUsername: 'me@example.com', apiPassword: PASS }, viewer)).statusCode, 403);
});

test('envoi SMS (route) : validations, segments, groupé, droits, routage DID, messagerie vocale', async () => {
  const { mk, call, world, viewer, events, db } = await setup();
  const inst = await mk('VoIP-1');
  await call(inst, 'POST', '/refresh');
  const send = (payload, h) => call(inst, 'POST', '/sms/send', h, payload);
  assert.equal((await send({ destinations: ['4185550100'], message: 'x' }, viewer)).statusCode, 403);
  assert.equal((await send({ destinations: ['123'], message: 'x' })).statusCode, 400);
  assert.equal((await send({ destinations: ['4185550100'], message: 'x', did: '5145550123' })).statusCode, 400); // DID sans SMS
  assert.equal((await send({ destinations: ['4185550100'], message: 'x', did: '4185550555' })).statusCode, 400); // DID inconnu
  assert.equal(world.sent.length, 0);
  const one = await send({ destinations: ['(418) 555-0100'], message: 'z'.repeat(170) });
  assert.equal(one.statusCode, 200, one.body);
  assert.deepEqual([one.json().did, one.json().segments, one.json().delivered], ['4185550199', 2, 1]);
  assert.deepEqual(world.sent.map((s) => [s.dst, s.message.length]), [['4185550100', 160], ['4185550100', 10]]);
  const t0 = Date.now();
  const bulk = await send({ destinations: ['4185550101', '4185550102', '4185550101'], message: 'Alerte' });
  assert.equal(bulk.json().results.length, 2); assert.ok(Date.now() - t0 >= 450, 'pause anti-throttling');
  assert.equal(types(events).filter((t) => t === 'voip-ms.sms.sent').length, 2);
  // le corps du message n'est ni audité ni émis
  assert.equal(JSON.stringify([events.map((e) => e.payload), db.cols.get('mod_voip_ms_actions').rows]).includes('Alerte'), false);

  // routage
  const route = (payload, h) => call(inst, 'POST', '/did/routing', h, payload);
  assert.equal((await route({ did: '4185550199', routing: { type: 'account', value: '100000_phone' } }, viewer)).statusCode, 403);
  assert.equal((await route({ did: '4185550199', routing: { type: 'evil', value: 'x' } })).statusCode, 400);
  assert.equal((await route({ did: '4185550199', routing: { type: 'account', value: 'a b;c' } })).statusCode, 400);
  assert.equal((await route({ did: '4185550777', routing: { type: 'vm', value: '101' } })).statusCode, 400);
  assert.equal((await route({ did: '4185550199', routing: { type: 'account', value: '100000_phone' } })).statusCode, 200);
  assert.equal((await route({ did: '4185550199', routing: { type: 'fwd', phoneNumber: '418-555-0111' } })).statusCode, 200);
  assert.deepEqual(world.routed, [{ did: '4185550199', routing: 'account:100000_phone' }, { did: '4185550199', routing: 'fwd:77' }]);

  // messagerie vocale
  assert.equal((await call(inst, 'GET', '/voicemails', viewer)).json().voicemails[0].mailbox, '101');
  assert.equal((await call(inst, 'GET', '/voicemails/101/messages')).json().messages[0].num, 1);
  const f = (await call(inst, 'GET', '/voicemails/101/messages/1/file')).json();
  assert.equal(Buffer.from(f.base64, 'base64').toString(), 'RIFFwav');
  assert.equal((await call(inst, 'GET', '/voicemails/1;rm/messages')).statusCode, 400);
});

test('webhook entrant : jeton obligatoire (404 sinon), ne fait pas confiance au contenu, synchronise', async () => {
  const { app, mk, call, world, events } = await setup();
  const inst = await mk('VoIP-1');
  await call(inst, 'POST', '/refresh');
  const hook = (qs, method = 'GET', payload) => app.inject({ method, url: `/api/modules/voip-ms/webhook/${inst.id}/sms${qs}`, ...(payload ? { payload, headers: { 'content-type': 'application/x-www-form-urlencoded' } } : {}) });
  assert.equal((await hook('')).statusCode, 404);
  assert.equal((await hook('?token=wrong')).statusCode, 404);
  assert.equal((await app.inject({ method: 'GET', url: '/api/modules/voip-ms/webhook/inconnu/sms?token=x' })).statusCode, 404);
  world.sms.push({ id: '9', date: '2026-12-13 11:00:00', type: '1', did: '4185550199', contact: '5145550002', message: 'vrai SMS' });
  const r = await hook(`?token=${HOOK}&from=6665550000&message=FORGED`);
  assert.equal(r.statusCode, 200); assert.equal(r.body, 'ok');
  for (let i = 0; i < 50 && !events.some((e) => e.type === 'voip-ms.sms.received'); i++) await new Promise((x) => setTimeout(x, 20));
  const recv = events.filter((e) => e.type === 'voip-ms.sms.received');
  assert.equal(recv.length, 1); assert.equal(recv[0].payload.message, 'vrai SMS'); assert.equal(JSON.stringify(recv).includes('FORGED'), false);
  assert.equal((await hook(`?token=${HOOK}`, 'POST', 'from=1&message=x')).statusCode, 200);
});

test('MCP : outils, drapeaux readOnly/destructive, exécution', async () => {
  const { mk, client, call, world } = await setup();
  const inst = await mk('VoIP-1');
  await call(inst, 'POST', '/refresh');
  const c = await client();
  const tools = (await c.listTools()).tools.filter((t) => t.name.startsWith('voip_ms_'));
  assert.deepEqual(tools.map((t) => t.name).sort(), ['voip_ms_get_account_status', 'voip_ms_get_recent_calls', 'voip_ms_get_recent_sms', 'voip_ms_send_sms']);
  const hint = (n) => tools.find((t) => t.name === n).annotations;
  assert.equal(hint('voip_ms_get_account_status').readOnlyHint, true); assert.equal(hint('voip_ms_send_sms').destructiveHint, true);
  const a = out(await c.callTool({ name: 'voip_ms_get_account_status', arguments: { instanceId: inst.id } }));
  assert.equal(a.balance.current, 25.5); assert.equal(a.subAccounts.length, 2); assert.equal(a.dids.length, 2);
  assert.equal(JSON.stringify(a).includes(PASS), false); assert.equal(JSON.stringify(a).includes('SIP-PASSWORD-LEAK'), false);
  const s = out(await c.callTool({ name: 'voip_ms_get_recent_sms', arguments: { instanceId: inst.id, search: 'ANCIEN' } }));
  assert.equal(s.count, 1);
  assert.equal(out(await c.callTool({ name: 'voip_ms_get_recent_sms', arguments: { instanceId: inst.id, contact: '5145550999' } })).count, 0);
  assert.deepEqual(out(await c.callTool({ name: 'voip_ms_get_recent_calls', arguments: { instanceId: inst.id, missedOnly: true } })).calls.map((x) => x.uniqueid), ['u1']);
  const sent = out(await c.callTool({ name: 'voip_ms_send_sms', arguments: { instanceId: inst.id, destination: '418-555-0100', message: 'Panne réseau détectée' } }));
  assert.deepEqual([sent.ok, sent.did, sent.segments], [true, '4185550199', 1]);
  assert.equal(world.sent.at(-1).message, 'Panne réseau détectée');
  const bad = await c.callTool({ name: 'voip_ms_send_sms', arguments: { instanceId: inst.id, destination: '123', message: 'x' } }).catch((e) => ({ isError: true, e }));
  assert.equal(bad.isError, true);
});
