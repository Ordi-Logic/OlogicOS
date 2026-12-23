// Module ssh-bastion : fédération (loader réel), cibles sans secret, pont PTY via Socket.io (rôle, propriété, limites,
// inactivité, déconnexion), audit/transcript, hôtes ad hoc et MCP — face à un faux connecteur SSH.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { io as ioc } from 'socket.io-client';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildServer } from '../../../core/backend/src/server.js';
import { loadConfig } from '../../../core/backend/src/config/env.js';
import { createCrypto } from '../../../core/backend/src/crypto/index.js';
import { hashPassword } from '../../../core/backend/src/auth/password.js';
import { memoryRepos } from '../../../core/backend/src/test-helpers.js';
import { getManager } from '../backend/sessionManager.js';
import { _resetForTests } from '../backend/store.js';

const ROOT = 'root-key-0123456789-abcdefghij';
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });
const until = async (fn, ms = 3000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 15)); } };

function fakeSsh() {
  const w = { ptys: [], execs: [], closed: 0 };
  const ssh = {
    async pty(target, o0 = {}) {
      const o = { onData() {}, onClose() {}, ...o0 };
      if (target.password === 'BAD') throw Object.assign(new Error('x'), { code: 'AUTH' });
      const p = { target, o, written: [], resizes: [], closed: false };
      w.ptys.push(p);
      setTimeout(() => o.onData(Buffer.from('\x1b[32mweb01\x1b[0m$ ')), 5);
      return {
        write: (d) => { p.written.push(d); o.onData(Buffer.from(String(d).replace('\r', '\r\nout\r\n'))); },
        resize: (c, r) => p.resizes.push([c, r]),
        close: () => { if (!p.closed) { p.closed = true; w.closed++; o.onClose('closed-local'); } },
      };
    },
    async exec(target, command) { w.execs.push({ target, command }); return { code: 0, stdout: 'hi\n', stderr: '', truncated: false }; },
    async hostKey() { return { sha256: 'SHA256:abc', sha256Hex: 'ab' }; },
    shellQuote: (s) => s,
  };
  return { w, ssh };
}

async function setup() {
  _resetForTests();
  const { w, ssh } = fakeSsh();
  const repos = memoryRepos();
  const pw = await hashPassword('correct-horse');
  for (const [email, role] of [['admin@x.io', 'admin'], ['op@x.io', 'operator'], ['op2@x.io', 'operator'], ['viewer@x.io', 'viewer']]) await repos.users.create({ email, passwordHash: pw, role });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MCP_API_KEY: ROOT, SCHEDULER_ENABLED: 'false' });
  const app = await buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }), connectorOverrides: { ssh } });
  await app.listen({ host: '127.0.0.1', port: 0 });
  cleanups.push(() => app.close());
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const tokens = {};
  const hdr = {};
  for (const e of ['admin@x.io', 'op@x.io', 'op2@x.io', 'viewer@x.io']) { tokens[e] = (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: e, password: 'correct-horse' } })).json().accessToken; hdr[e] = { authorization: `Bearer ${tokens[e]}` }; }
  const mk = async (moduleId, name, cfg) => { const r = await app.inject({ method: 'POST', url: '/api/instances', headers: hdr['admin@x.io'], payload: { moduleId, name, config: cfg } }); assert.equal(r.statusCode, 201, r.body); return r.json(); };
  const lin = await mk('linux-host-monitor', 'web01', { instanceName: 'web01', host: '10.0.0.5', username: 'mon', authType: 'password', password: 'SECRET-PW-LINUX' });
  const wlc = await mk('cisco-mobility-express', 'wlc1', { instanceName: 'wlc1', host: '10.0.0.9', username: 'admin', password: 'SECRET-PW-WLC' });
  const own = await mk('ssh-bastion', 'dev-box', { instanceName: 'dev-box', group: 'VMs', environment: 'prod', osType: 'linux', host: '10.0.0.20', port: 2222, username: 'root', authType: 'password', password: 'SECRET-PW-OWN' });
  const connect = async (email) => {
    const s = ioc(url, { auth: { token: tokens[email] }, transports: ['websocket'] });
    await new Promise((r, j) => { s.on('connect', r); s.on('connect_error', j); });
    const events = []; s.on('user-event', (e) => events.push(e));
    cleanups.push(() => s.close());
    const send = (type, payload) => new Promise((r) => s.timeout(3000).emit('module-message', { moduleId: 'ssh-bastion', type, payload }, (err, ack) => r(err ? { ok: false, error: 'timeout' } : ack)));
    return { s, events, send };
  };
  const api = (email, method, p, payload) => app.inject({ method, url: `/api/modules/ssh-bastion${p}`, headers: hdr[email], payload });
  return { w, app, hdr, url, lin, wlc, own, connect, api };
}
const tid = (m, i) => `${m}:${i.id}`;

test('cibles fédérées : 3 sources, aucun secret, rôles', async () => {
  const { app, hdr, lin, wlc, own, api } = await setup();
  const m = (await app.inject({ url: '/api/modules', headers: hdr['admin@x.io'] })).json().find((x) => x.id === 'ssh-bastion');
  assert.equal(m?.status, 'loaded', m?.error);
  const r = await api('op@x.io', 'GET', '/targets');
  assert.equal(r.statusCode, 200);
  const { targets } = r.json();
  assert.deepEqual(targets.map((t) => t.id).sort(), [tid('cisco-mobility-express', wlc), tid('linux-host-monitor', lin), tid('ssh-bastion', own)].sort());
  assert.deepEqual(targets.find((t) => t.sourceModule === 'cisco-mobility-express').osType, 'cisco-aireos');
  const dev = targets.find((t) => t.sourceModule === 'ssh-bastion');
  assert.deepEqual([dev.port, dev.group, dev.environment], [2222, 'VMs', 'prod']);
  assert.ok(!/SECRET|password/i.test(r.body), r.body);
  assert.equal((await api('viewer@x.io', 'GET', '/targets')).statusCode, 403);
  assert.equal((await api('viewer@x.io', 'GET', '/sessions')).statusCode, 403);
});

test('session PTY : secrets résolus côté serveur, flux, resize, propriété, transcript', async () => {
  const { w, lin, connect, api } = await setup();
  const op = await connect('op@x.io'); const op2 = await connect('op2@x.io'); const viewer = await connect('viewer@x.io');
  const a = await op.send('ssh-bastion.open', { targetId: tid('linux-host-monitor', lin), cols: 120, rows: 40 });
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.equal(w.ptys[0].target.password, 'SECRET-PW-LINUX'); // déchiffré côté serveur
  assert.ok(!JSON.stringify(a).includes('SECRET'));
  assert.deepEqual([w.ptys[0].o.cols, w.ptys[0].o.rows, w.ptys[0].o.term], [120, 40, 'xterm-256color']);
  const out = await until(() => op.events.find((e) => e.type === 'ssh-bastion.pty-data'));
  assert.match(Buffer.from(out.payload.data, 'base64').toString(), /\x1b\[32mweb01/); // flux brut (ANSI conservés) pour xterm
  assert.deepEqual(op2.events.filter((e) => e.type === 'ssh-bastion.pty-data'), []); // jamais diffusé à un autre utilisateur

  assert.equal((await op.send('ssh-bastion.input', { sessionId: a.sessionId, data: 'ls\r' })).ok, true);
  assert.deepEqual(w.ptys[0].written, ['ls\r']);
  assert.equal((await op.send('ssh-bastion.resize', { sessionId: a.sessionId, cols: 200, rows: 50 })).ok, true);
  assert.deepEqual(w.ptys[0].resizes, [[200, 50]]);
  // un autre utilisateur ne pilote pas la session ; un lecteur ne peut rien ouvrir
  assert.equal((await op2.send('ssh-bastion.input', { sessionId: a.sessionId, data: 'rm -rf /\r' })).error, 'session_not_found');
  assert.equal((await op2.send('ssh-bastion.close', { sessionId: a.sessionId })).error, 'session_not_found');
  assert.equal((await viewer.send('ssh-bastion.open', { targetId: tid('linux-host-monitor', lin) })).error, 'forbidden');
  assert.equal((await op.send('ssh-bastion.input', { sessionId: a.sessionId, data: 'x'.repeat(70_000) })).error, 'invalid_input');
  assert.equal((await op.send('ssh-bastion.open', { targetId: 'nimporte:quoi' })).error, 'target_not_found');
  assert.equal((await op.send('ssh-bastion.open', { targetId: '../etc' })).error, 'invalid_target');
  assert.equal((await op.send('ssh-bastion.inconnu', {})).error, 'unknown_message');

  assert.equal((await api('op@x.io', 'GET', '/sessions')).json().sessions.length, 1);
  assert.equal((await api('op2@x.io', 'GET', '/sessions')).json().sessions.length, 0);
  assert.equal((await api('op2@x.io', 'POST', `/sessions/${a.sessionId}/close`)).statusCode, 404);
  assert.equal((await op.send('ssh-bastion.close', { sessionId: a.sessionId })).ok, true);
  assert.ok(op.events.some((e) => e.type === 'ssh-bastion.pty-closed'));
  assert.equal(getManager().size, 0);

  const audit = (await api('op@x.io', 'GET', '/audit')).json().entries;
  assert.equal(audit.length, 1);
  assert.ok(!('transcript' in audit[0]) && audit[0].closeReason === 'closed' && audit[0].targetName === 'web01');
  const full = (await api('op@x.io', 'GET', `/audit/${audit[0].sessionId}`)).json();
  assert.match(full.transcript, /web01\$ ls\nout/);
  assert.ok(!full.transcript.includes('\x1b'));
  assert.equal((await api('op2@x.io', 'GET', '/audit')).json().entries.length, 0);
  assert.equal((await api('op2@x.io', 'GET', `/audit/${audit[0].sessionId}`)).statusCode, 404);
  assert.equal((await api('admin@x.io', 'GET', '/audit')).json().entries.length, 1);
});

test('limite par utilisateur, nettoyage à la déconnexion et inactivité', async () => {
  const { w, lin, connect } = await setup();
  const op = await connect('op@x.io');
  for (let i = 0; i < 5; i++) assert.equal((await op.send('ssh-bastion.open', { targetId: tid('linux-host-monitor', lin) })).ok, true);
  assert.equal((await op.send('ssh-bastion.open', { targetId: tid('linux-host-monitor', lin) })).error, 'too_many_sessions');
  op.s.close(); // déconnexion du socket : toutes ses sessions sont fermées
  await until(() => getManager().size === 0);
  assert.equal(w.closed, 5);

  const op2 = await connect('op2@x.io');
  const a = await op2.send('ssh-bastion.open', { targetId: tid('linux-host-monitor', lin) });
  getManager().sweepIdle(Date.now() + 29 * 60_000); assert.equal(getManager().size, 1);
  getManager().sweepIdle(Date.now() + 31 * 60_000);
  await until(() => getManager().size === 0);
  await until(() => op2.events.some((e) => e.type === 'ssh-bastion.pty-closed' && e.payload.sessionId === a.sessionId && e.payload.reason === 'idle-timeout'));
});

test('échec d\'authentification SSH : code seulement ; masquage du mot de passe dans le transcript', async () => {
  const { w, own, connect, api } = await setup();
  const op = await connect('op@x.io');
  const bad = await op.send('ssh-bastion.open', { adhoc: { host: '10.1.1.1', username: 'u', password: 'BAD', hostKeySha256: 'SHA256:abc' } });
  assert.deepEqual([bad.ok, bad.error], [false, 'AUTH']);
  const a = await op.send('ssh-bastion.open', { targetId: tid('ssh-bastion', own) });
  assert.equal(a.ok, true);
  assert.equal(w.ptys.at(-1).target.port, 2222);
  w.ptys.at(-1).o.onData(Buffer.from("root's password: "));
  await op.send('ssh-bastion.input', { sessionId: a.sessionId, data: 'hunter2\r' }); // fake : renvoie la saisie en écho
  await op.send('ssh-bastion.close', { sessionId: a.sessionId });
  const id = (await api('op@x.io', 'GET', '/audit')).json().entries.find((e) => e.sourceModule === 'ssh-bastion').sessionId;
  const t = (await api('op@x.io', 'GET', `/audit/${id}`)).json().transcript;
  assert.ok(!t.includes('hunter2'), t);
});

test('hôtes ad hoc : empreinte de clé obligatoire, cibles interdites, identifiants non persistés', async () => {
  const { w, connect, api } = await setup();
  const op = await connect('op@x.io');
  const base = { host: '10.1.1.1', username: 'u', password: 'ADHOC-PW' };
  assert.equal((await op.send('ssh-bastion.open', { adhoc: base })).error, 'host_key_required');
  assert.equal((await op.send('ssh-bastion.open', { adhoc: { ...base, host: '127.0.0.1', hostKeySha256: 'x' } })).error, 'forbidden_target');
  assert.equal((await op.send('ssh-bastion.open', { adhoc: { ...base, host: '169.254.169.254', hostKeySha256: 'x' } })).error, 'forbidden_target');
  assert.equal((await op.send('ssh-bastion.open', { adhoc: { ...base, username: 'a;b', hostKeySha256: 'x' } })).error, 'invalid_username');
  const ok = await op.send('ssh-bastion.open', { adhoc: { ...base, hostKeySha256: 'SHA256:abc' } });
  assert.equal(ok.ok, true);
  assert.equal(w.ptys.at(-1).target.hostKeySha256, 'SHA256:abc');
  await op.send('ssh-bastion.close', { sessionId: ok.sessionId });
  assert.ok(!JSON.stringify((await api('admin@x.io', 'GET', '/audit')).json()).includes('ADHOC-PW'));
  const hk = await api('op@x.io', 'POST', '/hostkey', { host: '10.1.1.1' });
  assert.equal(hk.json().sha256, 'SHA256:abc');
  assert.equal((await api('op@x.io', 'POST', '/hostkey', { host: '127.0.0.1' })).statusCode, 400);
});

test('test-connection (admin) et snippets (écriture admin)', async () => {
  const { own, api } = await setup();
  assert.equal((await api('op@x.io', 'POST', '/test-connection', { config: {} })).statusCode, 403);
  const r = await api('admin@x.io', 'POST', '/test-connection', { instanceId: own.id, config: { host: '10.0.0.20', port: 2222, username: 'root', authType: 'password', password: '********' } });
  assert.deepEqual([r.json().ok, r.json().hostKeySha256], [true, 'SHA256:abc']);
  const bad = await api('admin@x.io', 'POST', '/test-connection', { instanceId: own.id, config: { host: 'autre.example', port: 2222, username: 'root', authType: 'password', password: '********' } });
  assert.equal(bad.statusCode, 400); // hôte changé : le secret stocké n'est pas réutilisé
  const list = (await api('op@x.io', 'GET', '/snippets')).json().snippets;
  assert.ok(list.some((s) => s.command === 'zpool status -v') && list.some((s) => s.command === 'show ip interface brief') && list.some((s) => s.command === 'kubectl get pods -A'));
  assert.equal((await api('op@x.io', 'POST', '/snippets', { env: 'linux', title: 't', command: 'uptime' })).statusCode, 403);
  assert.equal((await api('admin@x.io', 'POST', '/snippets', { env: 'linux', title: 't', command: 'a\nb' })).statusCode, 400);
  const c = await api('admin@x.io', 'POST', '/snippets', { env: 'linux', title: 'Uptime', command: 'uptime', runDirect: true });
  assert.equal(c.statusCode, 200);
  assert.equal((await api('admin@x.io', 'DELETE', `/snippets/${c.json().id}`)).statusCode, 200);
});

test('MCP : outils, exec destructif, aucun secret', async () => {
  const { w, lin, own, url } = await setup();
  const c = new Client({ name: 't', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${ROOT}` } } }));
  cleanups.push(() => c.close());
  const tools = (await c.listTools()).tools.filter((t) => t.name.startsWith('ssh_bastion_'));
  assert.deepEqual(tools.map((t) => t.name).sort(), ['ssh_bastion_exec_adhoc', 'ssh_bastion_exec_command', 'ssh_bastion_get_active_sessions', 'ssh_bastion_get_host_key', 'ssh_bastion_list_available_targets']);
  const call = async (name, args) => { const r = await c.callTool({ name, arguments: { instanceId: own.id, ...args } }); return { err: r.isError, text: r.content[0].text }; };
  const l = await call('ssh_bastion_list_available_targets', {});
  assert.ok(!l.err && !/SECRET/.test(l.text) && l.text.includes('web01'));
  const e = await call('ssh_bastion_exec_command', { targetId: tid('linux-host-monitor', lin), command: 'uptime' });
  assert.ok(!e.err, e.text);
  assert.match(e.text, /"stdout": ?"hi\\n"/);
  assert.equal(w.execs[0].target.password, 'SECRET-PW-LINUX');
  assert.ok(!e.text.includes('SECRET'));
  assert.ok((await call('ssh_bastion_exec_command', { targetId: 'x:y', command: 'uptime' })).err);
  assert.ok(!(await call('ssh_bastion_get_active_sessions', {})).err);

  // Cible non configurée, sans instanceId.
  const bare = async (name, args) => { const r = await c.callTool({ name, arguments: args }); return { err: r.isError, text: r.content[0].text }; };
  const hk = await bare('ssh_bastion_get_host_key', { host: '10.1.1.1' });
  assert.ok(!hk.err && hk.text.includes('SHA256:abc'), hk.text);
  assert.ok((await bare('ssh_bastion_get_host_key', { host: '127.0.0.1' })).err);
  const adhoc = { host: '10.1.1.1', username: 'u', password: 'ADHOC-PW', hostKeySha256: 'SHA256:0123456789abcdef', command: 'uptime' };
  const ax = await bare('ssh_bastion_exec_adhoc', adhoc);
  assert.ok(!ax.err && !ax.text.includes('ADHOC-PW'), ax.text);
  assert.equal(w.execs.at(-1).target.password, 'ADHOC-PW');
  assert.equal(w.execs.at(-1).target.hostKeySha256, adhoc.hostKeySha256);
  const nopw = await bare('ssh_bastion_exec_adhoc', { ...adhoc, password: undefined });
  assert.ok(nopw.err && nopw.text.includes('invalid_auth'), nopw.text);
  assert.ok((await bare('ssh_bastion_exec_adhoc', { ...adhoc, host: '169.254.169.254' })).err);
});
