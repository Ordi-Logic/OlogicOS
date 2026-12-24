// Bout en bout : principal, maître secondaire et satellite ordinaire dans TROIS processus, sur un vrai MongoDB (base jetable, supprimée à la fin).
//   TEST_MONGO_URI=mongodb://hôte:27017 node --test src/cluster/master-ha.test.js        (durées du bail réduites pour le test)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, openSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';
import { KEY_PREFIX, b64urlEncode, signingInput } from '../licensing/format.js';
import { createMongoLeaseStore } from './master-lease.js';

const URI = process.env.TEST_MONGO_URI; const opts = { skip: URI ? false : 'TEST_MONGO_URI non défini', timeout: 170_000 };
const DB = `ologicos_test_${randomBytes(5).toString('hex')}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 25_000, what = '') => { const t = Date.now(); let last; while (Date.now() - t < ms) { try { last = await fn(); if (last) return last; } catch (e) { last = e.message; } await sleep(100); } throw new Error(`délai dépassé : ${what} (${JSON.stringify(last)})`); };
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
const alive = (port) => new Promise((r) => { const s = net.connect(port, '127.0.0.1', () => { s.destroy(); r(true); }); s.on('error', () => r(false)); });

async function dropDb(client) { assert.match(DB, /^ologicos_test_[0-9a-f]{10}$/); await client.db(DB).dropDatabase(); }

test('bail MongoDB : une seule prise parmi 20 demandes simultanées ; expiration, réservation et prolongation à l\'heure du serveur', opts, async (t) => {
  const client = await new MongoClient(URI, { serverSelectionTimeoutMS: 5000 }).connect();
  t.after(async () => { await client.db(`${DB}`).collection('system_master_lease').drop().catch(() => {}); await client.close(); });
  const s = createMongoLeaseStore(client.db(DB));
  await Promise.all([s.ensure(), s.ensure(), s.ensure()]);
  const won = (await Promise.all(Array.from({ length: 20 }, (_, i) => s.acquire({ holder: `n${i}`, bootId: `b${i}`, ttlMs: 1500 })))).filter(Boolean);
  assert.equal(won.length, 1); const a = { holder: won[0].holder, bootId: won[0].bootId };
  assert.equal(await s.acquire({ holder: 'x', bootId: 'x' }), null);
  assert.ok(await s.renew({ ...a, ttlMs: 1500 })); assert.equal(await s.renew({ holder: a.holder, bootId: 'autre' }), null);
  assert.ok(await s.acquire({ ...a, bootId: 'redemarre', allowSelf: true, ttlMs: 1000 }));
  await sleep(1300);
  const b = { holder: 'x', bootId: 'x' }; const l = await s.acquire({ ...b, ttlMs: 60_000 }); assert.deepEqual([l.holder, l.term, l.previous], ['x', 2, a.holder]);
  await s.hold({ ...b, ms: 120_000 }); assert.ok((await s.renew(b)).expiresAt); assert.ok((await s.read()).remainingMs > 100_000);
  await s.release({ ...b, to: 'y', graceMs: 1000 });
  assert.equal(await s.acquire({ holder: 'z', bootId: 'z' }), null, 'réservé à y');
  await sleep(1200); assert.ok(await s.acquire({ holder: 'z', bootId: 'z' }));
  await s.saveNode('z', { kind: 'primary', name: '$ne', modules: ['a'] }); const [n] = await s.listNodes(); assert.deepEqual([n.name, n.modules, n.ageMs < 5000], ['$ne', ['a'], true]);
});

test('maître secondaire : désignation, accès permanent, panne du principal, services continus, retour, bascule volontaire', opts, async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'olo-ha-')); const procs = {};
  const client = await new MongoClient(URI, { serverSelectionTimeoutMS: 5000 }).connect();
  t.after(async () => {
    for (const p of Object.values(procs)) { p.kill('SIGCONT'); p.kill('SIGKILL'); await p.gone; }
    await dropDb(client); await client.close();
    if (process.env.HA_KEEP) process.stderr.write(`journaux : ${dir}\n`); else rmSync(dir, { recursive: true, force: true });
  });
  // Module d'essai : état au niveau du fichier (comme web-server) ; ouvre un port là où son instance s'exécute et y expose son propre compteur.
  const mod = path.join(dir, 'modules', 'demo-ha'); mkdirSync(path.join(mod, 'backend'), { recursive: true }); mkdirSync(path.join(mod, 'locales'), { recursive: true });
  writeFileSync(path.join(mod, 'module.json'), JSON.stringify({ id: 'demo-ha', version: '1.0.0', apiVersion: 1, name: 'demo-ha', icon: 'box', category: 'tools', instanceConfig: { schema: [{ key: 'port', type: 'number', label: 'module.port', required: true }] }, connectors: [], permissions: ['net:listen'], events: [], jobs: [{ id: 'sync', handler: 'sync', defaultInterval: '1s' }], collections: [] }));
  writeFileSync(path.join(mod, 'backend', 'ctx.js'), 'let ctx = null; let runs = 0; const open = new Set();\nexport const bind = (c) => { ctx = c; };\nexport const state = { get ctx() { return ctx; }, open, next: () => ++runs };\n');
  writeFileSync(path.join(mod, 'backend', 'index.js'), `import { bind, state } from './ctx.js';
export async function register(ctx) { bind(ctx); return { jobs: { async sync(instance) {
  const id = String(instance._id ?? instance.id); const n = state.next();
  if (!state.open.has(id)) { const r = await state.ctx.listeners.bindTcp(id, { port: Number(instance.config.port), handler: (s) => { s.on('error', () => {}); s.end(String(process.pid) + ':' + id); } }); if (r?.tcp?.listening !== true) return { status: 'down' }; state.open.add(id); }
  return { status: 'ok', runs: n };
} }, onInstanceRemoved: (id) => { state.open.delete(id); return state.ctx.listeners.unbindTcp(id); } }; }`);
  for (const l of ['fr', 'en']) writeFileSync(path.join(mod, 'locales', `${l}.json`), '{}');
  mkdirSync(path.join(dir, 'root')); writeFileSync(path.join(dir, 'root', 'package.json'), readFileSync(new URL('../../../../package.json', import.meta.url)));
  const web = path.join(dir, 'web'); mkdirSync(web); writeFileSync(path.join(web, 'index.html'), '<html>interface</html>');

  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const P = {}; for (const k of ['webP', 'satP', 'webS', 'satS', 'svcS', 'svcNull']) P[k] = await freePort();
  const base = { PATH: process.env.PATH, HOME: dir, HOST: '127.0.0.1', LOG_LEVEL: 'info', MODULES_DIR: path.join(dir, 'modules'), FRONTEND_DIR: web, HA_LICENSE_PUB: publicKey.export({ type: 'spki', format: 'pem' }), HA_TIMINGS: JSON.stringify({ ttlMs: 6000, renewMs: 1000, fenceMs: 5000, pollMs: 500, rankDelayMs: 1000, presenceMs: 1000 }), DEPLOYMENT_MODE: 'standalone', UPDATER_ROOT_DIR: path.join(dir, 'root'), LOGIN_RATE_LIMIT: '1000', JITTER_MAX_MS: '0' };
  const logs = {};
  const run = (name, env) => {
    logs[name] ??= path.join(dir, `${name}.log`); const fd = openSync(logs[name], 'a');
    const p = spawn(process.execPath, [fileURLToPath(new URL('./ha-node.fixture.js', import.meta.url))], { env: { ...base, OLOGICOS_DATA_DIR: path.join(dir, `data-${name}`), ...env }, stdio: ['ignore', fd, fd] });
    p.gone = new Promise((r) => p.once('exit', r)); procs[name] = p; return p;
  };
  const envP = { PORT: String(P.webP), OLOGICOS_SATELLITE_PORT: String(P.satP), OLOGICOS_SATELLITE_PUBLIC_HOST: '127.0.0.1', MONGO_URI: URI, MONGO_DB: DB, ADMIN_EMAIL: 'admin@ha.io', ADMIN_PASSWORD: 'correct-horse-battery' };
  const urlP = `http://127.0.0.1:${P.webP}`; const urlS = `http://127.0.0.1:${P.webS}`;
  let token = null;
  const call = async (u, method, p, body) => { const r = await fetch(`${u}${p}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20_000) }); const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { /* vide */ } return { status: r.status, body: j, text }; };
  const node = async (u) => (await call(u, 'GET', '/api/node')).body;
  try {
    run('principal', envP);
    await until(async () => (await call(urlP, 'GET', '/api/health')).status === 200, 30_000, 'principal démarré');
    token = (await call(urlP, 'POST', '/api/auth/login', { email: 'admin@ha.io', password: 'correct-horse-battery' })).body.accessToken; assert.ok(token);
    const lic = b64urlEncode(JSON.stringify({ licenseId: randomUUID(), licensedTo: 'T', tier: 'enterprise', maxInstances: -1, features: ['satellites', 'cluster'], issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), supportUntil: null }));
    assert.equal((await call(urlP, 'POST', '/api/system/license/activate', { key: `${KEY_PREFIX}.${lic}.${b64urlEncode(sign(null, signingInput(lic), privateKey))}` })).status, 200);

    // Un satellite installé en mode secondaire et un satellite ordinaire.
    const enroll = async (name, env) => {
      const r = (await call(urlP, 'POST', '/api/system/satellites', { name })).body; const fp = (await call(urlP, 'GET', '/api/system/satellites')).body.channel.fingerprint;
      run(name, { OLOGICOS_MASTER_URL: `https://127.0.0.1:${P.satP}`, OLOGICOS_MASTER_FINGERPRINT: fp, OLOGICOS_ENROLL_TOKEN: r.enrollToken, ...env }); return r.satellite.id;
    };
    const idS = await enroll('secondaire', { OLOGICOS_ROLE: 'secondary', PORT: String(P.webS), OLOGICOS_SATELLITE_PORT: String(P.satS) });
    const idO = await enroll('ordinaire', { OLOGICOS_ROLE: 'satellite' });
    const sat = async (u, id) => (await call(u, 'GET', '/api/system/satellites')).body.items.find((x) => x.id === id);
    await until(async () => (await sat(urlP, idS)).status === 'online' && (await sat(urlP, idS)).masterCapable && (await sat(urlP, idO)).status === 'online', 30_000, 'satellites en ligne');
    assert.equal(await alive(P.webS), false, 'pas encore désigné : aucun serveur maître');

    // Désignations refusées, puis acceptée.
    const put = (id, b) => call(urlP, 'PUT', `/api/system/satellites/${id}/master-role`, { confirm: true, ...b });
    assert.deepEqual([(await put(idO, {})).body.error, (await put(idS, { channelUrl: 'http://x' })).body.error], ['NOT_MASTER_CAPABLE', 'INVALID_CHANNEL_URL']);
    assert.equal((await put(idS, { channelUrl: `https://127.0.0.1:${P.satS}`, mongoUri: 'mongodb://127.0.0.1:1/?serverSelectionTimeoutMS=300' })).body.error, 'MONGO_UNREACHABLE');
    const ok = await put(idS, { channelUrl: `https://127.0.0.1:${P.satS}` }); assert.equal(ok.status, 200, ok.text);
    for (const u of [(await call(urlP, 'GET', '/api/system/masters')).text, (await call(urlP, 'GET', '/api/system/satellites')).text]) assert.doesNotMatch(u, /mongodb:\/\/|masterKey|jwtSecret/);
    assert.equal(statSync(path.join(dir, 'data-secondaire', 'secrets', 'secondary.json')).mode & 0o777, 0o600);

    // Accès permanent par le secondaire.
    await until(async () => { const n = await node(urlS); return n?.state === 'standby' && n.active === 'primary'; }, 30_000, 'secondaire en veille');
    assert.match((await call(urlS, 'GET', '/')).text, /interface/);
    assert.equal((await call(urlS, 'GET', '/api/system/masters')).status, 200);
    const mk = async (u, name, port, satelliteId) => { const r = await call(u, 'POST', '/api/instances', { moduleId: 'demo-ha', name, config: { port }, ...(satelliteId ? { satelliteId } : {}) }); assert.equal(r.status, 201, r.text); return r.body.id; };
    await mk(urlS, 'service du secondaire', P.svcS, idS); // créé DEPUIS le secondaire
    await mk(urlS, 'service du maître', P.svcNull, null);
    const read = (port) => new Promise((res) => { let b = ''; const s = net.connect(port, '127.0.0.1'); s.on('data', (d) => { b += d; }); s.on('end', () => res(b)); s.on('error', () => res('')); });
    await until(async () => (await read(P.svcS)) && (await read(P.svcNull)), 30_000, 'services ouverts');
    assert.equal(+(await read(P.svcS)).split(':')[0], procs.secondaire.pid); assert.equal(+(await read(P.svcNull)).split(':')[0], procs.principal.pid);
    await until(async () => { const m = (await call(urlP, 'GET', '/api/system/masters')).body.items.find((x) => x.id === idS); return m?.ready && m.online; }, 15_000, 'secondaire prêt');
    await until(() => (JSON.parse(readFileSync(path.join(dir, 'data-ordinaire', 'secrets', 'satellite.json'), 'utf8')).masters ?? []).length === 2, 15_000, 'satellite ordinaire informé des deux maîtres');

    // Panne franche du principal.
    let missed = 0; let probing = true; const probe = (async () => { while (probing) { if (!(await read(P.svcS))) missed++; await sleep(150); } })();
    const t0 = Date.now(); procs.principal.kill('SIGKILL'); await procs.principal.gone;
    assert.equal((await call(urlS, 'GET', '/api/system/masters')).body.error, 'MASTER_SWITCHING');
    await until(async () => (await call(urlS, 'GET', '/api/health/active')).status === 200, 40_000, 'secondaire actif');
    process.stderr.write(`# relais actif après ${Date.now() - t0} ms (bail de 6 s)\n`);
    await until(async () => (await sat(urlS, idO)).status === 'online' && (await sat(urlS, idS)).status === 'online', 30_000, 'satellites reconnectés'); // même jeton d'accès
    process.stderr.write(`# satellites reconnectés après ${Date.now() - t0} ms\n`);
    await until(async () => +(await read(P.svcNull)).split(':')[0] === procs.secondaire.pid, 30_000, 'service du maître repris');
    assert.equal(+(await read(P.svcS)).split(':')[0], procs.secondaire.pid);
    const jobs = async (u) => (await call(u, 'GET', '/api/instances')).body; await until(async () => (await jobs(urlS)).filter((i) => i.moduleId === 'demo-ha').every((i) => i.status === 'ok'), 20_000, 'collectes reprises');
    assert.equal((await call(urlS, 'POST', '/api/system/updates/apply', {})).status >= 400, true);
    const events = (await client.db(DB).collection('system_events').find({ type: /^core\.master/ }).toArray()).map((e) => e.type); assert.ok(events.includes('core.master.failover'), String(events));
    assert.equal((await call(urlS, 'DELETE', `/api/system/satellites/${idS}/master-role`)).body.error, 'MASTER_ACTIVE');

    // Retour du principal : en veille, accessible.
    run('principal', envP);
    await until(async () => { const n = await node(urlP); return n?.state === 'standby' && n.active === 'secondary'; }, 30_000, 'principal en veille');
    assert.equal((await call(urlP, 'GET', '/api/system/masters')).body.activeId, idS);
    // Rendre la main, demandé depuis le principal en veille.
    const m = await until(async () => (await call(urlP, 'GET', '/api/system/masters')).body.items.find((x) => x.kind === 'primary' && x.ready), 15_000, 'principal prêt');
    assert.equal((await call(urlP, 'POST', '/api/system/masters/promote', { id: m.id, confirm: true })).status, 202);
    await until(async () => (await call(urlP, 'GET', '/api/health/active')).status === 200 && (await node(urlS))?.state === 'standby', 40_000, 'principal de nouveau actif');
    await until(async () => +(await read(P.svcNull)).split(':')[0] === procs.principal.pid, 30_000, 'service du maître rendu');
    await until(async () => (await sat(urlP, idO)).status === 'online' && (await sat(urlP, idS)).status === 'online', 30_000, 'satellites revenus');

    // Processus gelé : au réveil, l'ancien maître se retire ; un seul maître actif.
    procs.principal.kill('SIGSTOP');
    await until(async () => (await call(urlS, 'GET', '/api/health/active')).status === 200, 40_000, 'relais pendant le gel');
    procs.principal.kill('SIGCONT');
    await until(async () => (await node(urlP))?.state === 'standby', 20_000, 'ancien maître retiré');
    assert.equal((await call(urlS, 'GET', '/api/health/active')).status, 200);
    probing = false; await probe;
    assert.equal(missed, 0, 'le service du secondaire n\'a jamais été interrompu');
    assert.equal(procs.secondaire.exitCode, null);

    // Retrait du rôle : principal actif d'abord, puis secrets effacés.
    const back = await until(async () => (await call(urlS, 'GET', '/api/system/masters')).body.items.find((x) => x.kind === 'primary' && x.ready), 15_000, 'principal prêt');
    await call(urlS, 'POST', '/api/system/masters/promote', { id: back.id, confirm: true });
    await until(async () => (await call(urlP, 'GET', '/api/health/active')).status === 200 && (await sat(urlP, idS)).status === 'online', 40_000, 'principal actif');
    assert.deepEqual((await call(urlP, 'DELETE', `/api/system/satellites/${idS}/master-role`)).body, { erased: true });
    await until(async () => !(await alive(P.webS)), 15_000, 'serveur du secondaire arrêté');
    assert.throws(() => statSync(path.join(dir, 'data-secondaire', 'secrets', 'secondary.json')));
    assert.equal(+(await read(P.svcS)).split(':')[0], procs.secondaire.pid, 'redevenu simple satellite, service toujours ouvert');
    const audits = (await client.db(DB).collection('audit_logs').find({ action: /^master\./ }).toArray()); assert.ok(audits.some((a) => a.action === 'master.designate')); assert.doesNotMatch(JSON.stringify(audits), /mongodb:/);
    for (const f of Object.values(logs)) assert.doesNotMatch(readFileSync(f, 'utf8'), new RegExp(JSON.parse(readFileSync(path.join(dir, 'data-principal', 'secrets', 'keys.json'), 'utf8')).masterKey));
  } catch (e) {
    const jobs = await client.db(DB).collection('scheduled_jobs').find({ moduleId: 'demo-ha' }).toArray().catch(() => []); process.stderr.write(`--- jobs ${JSON.stringify(jobs.map(({ _id, instanceId, ...r }) => r)).slice(0, 1500)}\n`);
    for (const [n, f] of Object.entries(logs)) process.stderr.write(`--- ${n}\n${readFileSync(f, 'utf8').split('\n').slice(-12).map((l) => l.slice(0, 300)).join('\n')}\n`);
    throw e;
  }
});
