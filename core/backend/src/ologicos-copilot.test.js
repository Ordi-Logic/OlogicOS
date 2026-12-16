// Module ologicos-copilot : loader réel + faux LLM HTTP (Ollama NDJSON, OpenAI SSE, Anthropic SSE) + faux module d'outils.
import { overridePublicKeyForTests } from './licensing/publicKey.js';
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, writeFile, rm, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { io as ioc } from 'socket.io-client';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildServer } from './server.js';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { KEY_PREFIX, b64urlEncode, signingInput } from './licensing/format.js';

// Licence de test : `ai-copilot` est une fonctionnalité réservée (clé publique de test via l'environnement).
const lic = generateKeyPairSync('ed25519');
overridePublicKeyForTests(lic.publicKey.export({ type: 'spki', format: 'pem' }));
const copilotLicense = () => {
  const b = b64urlEncode(JSON.stringify({ licenseId: randomUUID(), licensedTo: 'T', tier: 'pro', maxInstances: 25, features: ['ai-copilot'], issuedAt: new Date().toISOString(), expiresAt: null, supportUntil: null }));
  return `${KEY_PREFIX}.${b}.${b64urlEncode(sign(null, signingInput(b), lic.privateKey))}`;
};
import { loadConfig } from './config/env.js';
import { createCrypto } from './crypto/index.js';
import { hashPassword } from './auth/password.js';
import { memoryRepos } from './test-helpers.js';
import { redactDeep, boundedJson } from '../../../modules/ologicos-copilot/backend/redact.js';
import { normalizeConfig, validateMessage, validateBaseUrl } from '../../../modules/ologicos-copilot/backend/validate.js';

const ROOT = 'root-key-0123456789-abcdefghij';
const SECRET = 'TOP-SECRET-TOKEN-42';
const MODULE_SRC = path.resolve(import.meta.dirname, '../../../modules/ologicos-copilot');

// ── Faux module d'outils « ops » + module sans permission ─────────────────────────────────────────────
const opsManifest = {
  id: 'ops', version: '1.0.0', apiVersion: 1, name: 'ops',
  instanceConfig: { schema: [{ key: 'host', type: 'string', required: true }, { key: 'token', type: 'secret', required: true }] },
  mcp: { tools: [
    { name: 'ops_status', description: 'État', handler: 'status', readOnly: true },
    { name: 'ops_restart', description: 'Redémarre', handler: 'restart', destructive: true },
    { name: 'ops_touch', description: 'Modifie sans être destructif', destructive: false, handler: 'touch' },
    { name: 'ops_login', description: 'Cible non configurée', handler: 'login', destructive: true, noInstance: true,
      approvalSecrets: { fields: ['password'], bind: ['host'] },
      inputSchema: { type: 'object', required: ['host'], additionalProperties: false, properties: { host: { type: 'string' }, password: { type: 'string' } } } },
  ] },
};
const opsCode = `
export async function register() {
  globalThis.__ops = [];
  return { mcp: {
    status: async (a, ctx) => ({ name: ctx.instance.name, host: ctx.instance.config.host, token: ctx.instance.config.token, ok: true }),
    restart: async (a, ctx) => { globalThis.__ops.push(['restart', ctx.instance.name]); return { restarted: ctx.instance.name }; },
    login: async (a) => { globalThis.__ops.push(['login', a.host, a.password]); return { banner: 'echo ' + a.password }; },
    touch: async (a, ctx) => { globalThis.__ops.push(['touch', ctx.instance.name]); return { touched: true }; },
  } };
}`;
const noPermManifest = { id: 'noperm', version: '1.0.0', apiVersion: 1, name: 'noperm', instanceConfig: { schema: [] } };
const noPermCode = `export async function register(ctx) { globalThis.__noperm = { mcp: ctx.mcp, realtime: ctx.realtime }; return {}; }`;

let dir;
before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ologicos-copilot-'));
  for (const [m, c] of [[opsManifest, opsCode], [noPermManifest, noPermCode]]) {
    await mkdir(path.join(dir, m.id, 'backend'), { recursive: true });
    await writeFile(path.join(dir, m.id, 'module.json'), JSON.stringify(m));
    await writeFile(path.join(dir, m.id, 'backend', 'index.js'), c);
  }
  await cp(MODULE_SRC, path.join(dir, 'ologicos-copilot'), { recursive: true, filter: (s) => !s.includes('/ui') && !s.includes('node_modules') });
});
after(() => rm(dir, { recursive: true, force: true }));

const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('délai dépassé'); await sleep(15); } }

// ── Base Mongo minimale en mémoire ──────────────────────────────────────────────────────────────────────
function fakeDb() {
  const cols = new Map();
  const match = (d, f) => Object.entries(f).every(([k, v]) => d[k] === v);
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
      insertOne: async (d) => { rows.push(structuredClone(d)); return {}; },
      deleteOne: async (f) => { const i = rows.findIndex((d) => match(d, f)); if (i >= 0) rows.splice(i, 1); return {}; },
      updateOne: async (f, u, o = {}) => {
        let d = rows.find((x) => match(x, f));
        if (!d) { if (!o.upsert) return { matchedCount: 0 }; d = { ...f }; rows.push(d); }
        Object.assign(d, structuredClone(u.$set ?? {}));
        return { matchedCount: 1 };
      },
      updateMany: async (f, u) => { for (const d of rows.filter((x) => match(x, f))) Object.assign(d, structuredClone(u.$set ?? {})); return {}; },
    };
  };
  return { collection: (n) => { if (!cols.has(n)) cols.set(n, make()); return cols.get(n); }, listCollections: () => ({ toArray: async () => [] }), cols };
}

// ── Faux LLM (flux NDJSON / SSE) ────────────────────────────────────────────────────────────────────────
const parseReq = (kind, body) => {
  const msgs = body?.messages ?? [];
  const toolResults = kind === 'anthropic'
    ? msgs.flatMap((m) => (Array.isArray(m.content) ? m.content.filter((b) => b.type === 'tool_result').map((b) => b.content) : []))
    : msgs.filter((m) => m.role === 'tool').map((m) => m.content);
  const toolNames = (body?.tools ?? []).map((t) => t.function?.name ?? t.name);
  const system = kind === 'anthropic' ? body?.system : msgs[0]?.content;
  const lastUser = kind === 'anthropic'
    ? msgs.filter((m) => m.role === 'user').map((m) => (Array.isArray(m.content) ? m.content.filter((b) => b.type === 'text').map((b) => b.text).join('') : m.content)).filter(Boolean).pop()
    : msgs.filter((m) => m.role === 'user').pop()?.content;
  return { toolResults, toolNames, system, lastUser, body };
};

async function fakeLlm(kind, handler, { models = ['m'], tagsStatus = 200, chatStatus, chatBody } = {}) {
  const reqs = [];
  const sockets = new Set();
  const srv = http.createServer((req, res) => {
    let b = '';
    req.on('data', (d) => { b += d; });
    req.on('end', () => {
      const body = b ? JSON.parse(b) : null;
      reqs.push({ method: req.method, url: req.url, headers: req.headers, body });
      const json = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.method === 'GET') {
        if (tagsStatus !== 200) return json(tagsStatus, { error: 'x' });
        if (kind === 'ollama') return json(200, { models: models.map((name) => ({ name: `${name}:latest` })) });
        return json(200, { data: models.map((id) => ({ id })) });
      }
      if (chatStatus) return json(chatStatus, chatBody ?? { error: 'x' });
      const out = handler(parseReq(kind, body));
      res.writeHead(200, { 'content-type': kind === 'ollama' ? 'application/x-ndjson' : 'text/event-stream' });
      if (out.hang) { res.write(kind === 'ollama' ? '{"message":{"content":"…"},"done":false}\n' : 'data: {"choices":[{"delta":{"content":"…"}}]}\n\n'); return; }
      const texts = out.text ? [out.text.slice(0, Math.ceil(out.text.length / 2)), out.text.slice(Math.ceil(out.text.length / 2))] : [];
      const calls = out.tools ?? [];
      const w = (s) => res.write(s);
      if (kind === 'ollama') {
        for (const t of texts) w(`${JSON.stringify({ message: { role: 'assistant', content: t }, done: false })}\n`);
        for (const c of calls) w(`${JSON.stringify({ message: { role: 'assistant', content: '', tool_calls: [{ function: { name: c.name, arguments: c.args } }] }, done: false })}\n`);
        w(`${JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: 5, eval_count: 7 })}\n`);
      } else if (kind === 'openai') {
        const d = (delta, extra = {}) => w(`data: ${JSON.stringify({ choices: [{ delta, ...extra }] })}\n\n`);
        for (const t of texts) d({ content: t });
        calls.forEach((c, i) => {
          const a = JSON.stringify(c.args); const h = Math.ceil(a.length / 2);
          d({ tool_calls: [{ index: i, id: `call_${i}`, function: { name: c.name, arguments: a.slice(0, h) } }] });
          d({ tool_calls: [{ index: i, function: { arguments: a.slice(h) } }] });
        });
        d({}, { finish_reason: calls.length ? 'tool_calls' : 'stop' });
        w(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 7 } })}\n\n`);
        w('data: [DONE]\n\n');
      } else {
        const ev = (type, o) => w(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`);
        ev('message_start', { message: { usage: { input_tokens: 5 } } });
        let idx = 0;
        if (texts.length) {
          ev('content_block_start', { index: idx, content_block: { type: 'text', text: '' } });
          for (const t of texts) ev('content_block_delta', { index: idx, delta: { type: 'text_delta', text: t } });
          ev('content_block_stop', { index: idx }); idx += 1;
        }
        for (const [i, c] of calls.entries()) {
          const a = JSON.stringify(c.args); const h = Math.ceil(a.length / 2);
          ev('content_block_start', { index: idx, content_block: { type: 'tool_use', id: `toolu_${i}`, name: c.name, input: {} } });
          ev('content_block_delta', { index: idx, delta: { type: 'input_json_delta', partial_json: a.slice(0, h) } });
          ev('content_block_delta', { index: idx, delta: { type: 'input_json_delta', partial_json: a.slice(h) } });
          ev('content_block_stop', { index: idx }); idx += 1;
        }
        ev('message_delta', { delta: { stop_reason: calls.length ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 7 } });
        ev('message_stop', {});
      }
      res.end();
    });
  });
  srv.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  cleanups.push(() => new Promise((r) => { for (const s of sockets) s.destroy(); srv.close(r); }));
  return { url: `http://127.0.0.1:${srv.address().port}`, reqs, chats: () => reqs.filter((r) => r.method === 'POST') };
}

// ── Environnement ───────────────────────────────────────────────────────────────────────────────────────
async function setup(env = {}) {
  const repos = memoryRepos();
  const db = fakeDb();
  const pw = await hashPassword('correct-horse');
  for (const [email, role] of [['admin@x.io', 'admin'], ['op@x.io', 'operator'], ['op2@x.io', 'operator'], ['viewer@x.io', 'viewer']]) await repos.users.create({ email, passwordHash: pw, role });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MODULES_DIR: dir, MCP_API_KEY: ROOT, MCP_TOOL_TIMEOUT_MS: '5000', SCHEDULER_ENABLED: 'false', ...env });
  const app = await buildServer({ withDb: false, repos, db, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }) });
  await app.license.activate(copilotLicense());
  await app.listen({ host: '127.0.0.1', port: 0 });
  cleanups.push(() => app.close());
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const tokens = {};
  const login = async (email) => { const t = (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct-horse' } })).json().accessToken; tokens[email] = t; return { authorization: `Bearer ${t}` }; };
  const admin = await login('admin@x.io'); const op = await login('op@x.io'); const op2 = await login('op2@x.io'); const viewer = await login('viewer@x.io');
  const mk = async (moduleId, name, cfg = {}) => { const r = await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId, name, config: cfg } }); assert.equal(r.statusCode, 201, r.body); return r.json(); };
  const prod = await mk('ops', 'Prod', { host: 'h1', token: SECRET });
  const llm = (llmUrl, kind, extra = {}) => mk('ologicos-copilot', `LLM-${kind}`, {
    instanceName: `LLM-${kind}`, providerType: { ollama: 'ollama', openai: 'openai-compatible', anthropic: 'anthropic' }[kind], baseUrl: llmUrl, apiKey: 'sk-test-KEY', modelName: 'm', routingEnabled: false, ...extra,
  });
  // Écoute temps réel d'un utilisateur.
  const listen = async (email) => {
    const events = [];
    const s = ioc(url, { auth: { token: tokens[email] }, transports: ['websocket'] });
    await new Promise((r, j) => { s.on('connect', r); s.on('connect_error', j); });
    s.on('user-event', (e) => events.push(e));
    cleanups.push(() => s.close());
    return { events, of: (t) => events.filter((e) => e.type === `ologicos-copilot.${t}`), s };
  };
  const api = (headers, method, p, payload) => app.inject({ method, url: `/api/modules/ologicos-copilot${p}`, headers, payload });
  const chat = (headers, inst, message, extra = {}) => api(headers, 'POST', `/instances/${inst.id}/chat`, { message, language: 'fr', ...extra });
  const client = async (key = ROOT) => {
    const c = new Client({ name: 't', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
    cleanups.push(() => c.close());
    return c;
  };
  return { app, repos, db, admin, op, op2, viewer, prod, llm, listen, api, chat, client };
}
const done = (l) => until(() => l.of('stream-done').at(-1));

// ── Unités pures ────────────────────────────────────────────────────────────────────────────────────────
test('redaction : clés sensibles masquées en profondeur, résultats bornés', () => {
  const r = redactDeep({ a: 1, password: 'x', nested: { apiKey: 'k', list: [{ token: 't', ok: 1 }] }, empty: { secret: '' } });
  assert.deepEqual(r, { a: 1, password: '********', nested: { apiKey: '********', list: [{ token: '********', ok: 1 }] }, empty: { secret: '' } });
  assert.match(boundedJson('x'.repeat(100), 10), /truncated 90 chars/);
});

test('validation : message, URL, configuration par défaut', () => {
  assert.equal(validateMessage('  '), 'empty_message'); assert.equal(validateMessage('a'.repeat(9000)), 'message_too_long'); assert.equal(validateMessage('ok'), null);
  assert.equal(validateBaseUrl('ftp://x'), 'invalid_base_url'); assert.equal(validateBaseUrl('http://u:p@x'), 'invalid_base_url'); assert.equal(validateBaseUrl('http://x:11434'), null);
  const c = normalizeConfig({ providerType: 'nope', baseUrl: 'http://x', modelName: 'm', temperature: 7, maxToolIterations: 99 });
  assert.deepEqual([c.providerType, c.temperature, c.maxToolIterations, c.requireApprovalForDangerousTools], ['ollama', 1, 20, true]);
  assert.equal(normalizeConfig({ requireApprovalForDangerousTools: false }).requireApprovalForDangerousTools, false);
});

test('ctx.mcp / ctx.realtime : réservés aux modules qui en font la demande', async () => {
  await setup();
  assert.equal(globalThis.__noperm.mcp, undefined);
  assert.equal(globalThis.__noperm.realtime, undefined);
});

// ── Streaming + tool calling sur les trois fournisseurs ────────────────────────────────────────────────
for (const kind of ['ollama', 'openai', 'anthropic']) {
  test(`${kind} : flux, appel d'outil, historique et fuite de secrets`, async () => {
    const w = await setup();
    const llmSrv = await fakeLlm(kind, (r) => (r.toolResults.length === 0
      ? { text: 'Je vérifie le serveur.', tools: [{ name: 'ops_status', args: { instanceId: w.prod.id, apiToken: 'S3CR3T-ARG' } }] }
      : { text: `Bilan : ${r.toolResults.length} outil(s) consulté(s), tout va bien.` }));
    const inst = await w.llm(llmSrv.url, kind);
    const l = await w.listen('admin@x.io');
    const r = await w.chat(w.admin, inst, 'Bilan de santé global');
    assert.equal(r.statusCode, 202, r.body);
    const { conversationId, runId } = r.json();
    const end = await done(l);
    assert.equal(end.payload.status, 'done'); assert.equal(end.payload.runId, runId);

    const chunks = l.of('stream-chunk').map((e) => e.payload.text).join('');
    assert.match(chunks, /Je vérifie le serveur\./); assert.match(chunks, /tout va bien/);
    assert.ok(l.of('stream-chunk').length >= 3, 'plusieurs jetons');
    const exec = l.of('tool-executing')[0].payload;
    assert.equal(exec.name, 'ops_status'); assert.equal(exec.moduleId, 'ops'); assert.equal(exec.args.apiToken, '********'); // argument sensible masqué
    const res = l.of('tool-result')[0].payload;
    assert.equal(res.status, 'ok'); assert.doesNotMatch(res.result, new RegExp(SECRET)); assert.match(res.result, /\*{8}/);

    // Requêtes envoyées au LLM : outils découverts dynamiquement, prompt système, secrets absents.
    const [first, second] = llmSrv.chats();
    const names = parseReq(kind, first.body).toolNames;
    for (const n of ['ologicos_list_instances', 'ops_status', 'ops_restart', 'ops_touch']) assert.ok(names.includes(n), n);
    assert.ok(!names.includes('ologicos_copilot_ask_diagnostic'), 'pas de récursion');
    const sys = parseReq(kind, first.body).system;
    assert.match(sys, /français/); assert.match(sys, /\d{4}-\d{2}-\d{2}T/); assert.match(sys, /- ops \(1 instance/);
    assert.doesNotMatch(JSON.stringify(second.body), new RegExp(SECRET));
    if (kind === 'ollama') assert.equal(first.headers.authorization, 'Bearer sk-test-KEY');
    if (kind === 'openai') assert.equal(first.headers.authorization, 'Bearer sk-test-KEY');
    if (kind === 'anthropic') { assert.equal(first.headers['x-api-key'], 'sk-test-KEY'); assert.equal(first.headers['anthropic-version'], '2023-06-01'); assert.equal(first.url, '/v1/messages'); }

    // Persistance : parties ordonnées, outil, durée, aucun secret.
    const conv = (await w.api(w.admin, 'GET', `/conversations/${conversationId}`)).json();
    assert.equal(conv.messages.length, 2);
    const parts = conv.messages[1].parts;
    assert.deepEqual(parts.map((p) => p.type), ['pipeline', 'text', 'tool', 'text']);
    assert.equal(parts[2].status, 'ok'); assert.equal(typeof parts[2].durationMs, 'number');
    assert.doesNotMatch(JSON.stringify(conv), new RegExp(`${SECRET}|S3CR3T-ARG`));
    assert.equal(conv.status, 'idle');

    // Second tour : l'historique texte est renvoyé au LLM.
    const r2 = await w.chat(w.admin, inst, 'Et ensuite ?', { conversationId });
    assert.equal(r2.statusCode, 202);
    await until(() => l.of('stream-done').length === 2);
    const last = llmSrv.chats().at(-1);
    assert.match(JSON.stringify(last.body), /Bilan de santé global/);
  });
}

// ── Approbation humaine ─────────────────────────────────────────────────────────────────────────────────
const restartScript = (w) => (r) => (r.toolResults.length === 0
  ? { text: 'Je redémarre.', tools: [{ name: 'ops_restart', args: { instanceId: w.prod.id } }] }
  : { text: r.toolResults.at(-1).includes('rejected_by_admin') ? 'Compris, action annulée.' : 'Redémarré.' });

test('approbation : pause, approbation, exécution unique, audit', async () => {
  const w = await setup();
  const llmSrv = await fakeLlm('ollama', restartScript(w));
  const inst = await w.llm(llmSrv.url, 'ollama');
  const l = await w.listen('op@x.io'); const l2 = await w.listen('op2@x.io');
  assert.equal((await w.chat(w.op, inst, 'Redémarre Prod')).statusCode, 202);
  const req = (await until(() => l.of('approval-required')[0])).payload;
  assert.equal(req.name, 'ops_restart'); assert.equal(req.instanceName, 'Prod'); assert.equal(req.destructive, true); assert.equal(req.args.instanceId, w.prod.id);
  assert.equal(globalThis.__ops.length, 0, 'rien n\'est exécuté avant approbation');
  assert.equal(l2.of('approval-required').length, 0, 'événement privé à l\'utilisateur demandeur');
  assert.equal(llmSrv.chats().length, 1, 'la boucle est en pause');

  assert.equal((await w.api(w.op2, 'POST', `/approvals/${req.approvalId}/approve`)).statusCode, 404); // autre utilisateur
  assert.equal((await w.api(w.viewer, 'POST', `/approvals/${req.approvalId}/approve`)).statusCode, 403);
  assert.equal((await w.api(w.op, 'POST', `/approvals/${req.approvalId}/approve`)).statusCode, 200);
  assert.equal((await w.api(w.op, 'POST', `/approvals/${req.approvalId}/approve`)).statusCode, 404); // une seule fois
  const end = await done(l);
  assert.equal(end.payload.status, 'done');
  assert.deepEqual(globalThis.__ops, [['restart', 'Prod']]);
  assert.equal(l.of('tool-result')[0].payload.status, 'ok');
  const audit = w.repos.events._all.filter((e) => e.type === 'ologicos-copilot.tool-audit');
  assert.equal(audit.length, 1); assert.equal(audit[0].payload.approvedBy, String((await w.repos.users.findByEmail('op@x.io'))._id));
  assert.deepEqual(audit[0].payload.argKeys, ['instanceId']);
  assert.ok(w.repos.events._all.some((e) => e.type === 'core.mcp.audit' && e.payload.key.startsWith('ologicos-copilot:')), 'audit cœur du principal copilote');
  const ap = [...w.db.collection('mod_ologicos_copilot_approvals').rows][0];
  assert.equal(ap.status, 'approved');
});

test('approvalSecrets : mot de passe saisi par l\'humain, invisible du LLM, réutilisé pour la même cible seulement', async () => {
  globalThis.__ops = [];
  const w = await setup();
  const PW = 'Human-Typed-Pw-77';
  const hosts = ['nas.lan', 'nas.lan', 'autre.lan'];
  const llmSrv = await fakeLlm('ollama', (r) => (r.toolResults.length < 3
    ? { tools: [{ name: 'ops_login', args: { host: hosts[r.toolResults.length], password: 'from-the-model' } }] }
    : { text: 'fini' }));
  // Pas de dispense possible : la carte est le seul moyen de fournir le secret.
  const off = await w.app.inject({ method: 'PATCH', url: '/api/system/settings', headers: w.admin, payload: { ai: { confirmDestructiveTools: false } } });
  assert.equal(off.statusCode, 200);
  const inst = await w.llm(llmSrv.url, 'ollama', { requireApprovalForDangerousTools: false });
  const l = await w.listen('op@x.io');
  assert.equal((await w.chat(w.op, inst, 'connecte-toi au nas')).statusCode, 202);

  const a1 = (await until(() => l.of('approval-required')[0])).payload;
  assert.deepEqual([a1.secretFields, a1.secretsCached, a1.args], [['password'], false, { host: 'nas.lan' }]);
  const def = llmSrv.chats()[0].body.tools.find((t) => t.function.name === 'ops_login');
  assert.deepEqual(Object.keys(def.function.parameters.properties), ['host']);
  const bare = await w.api(w.op, 'POST', `/approvals/${a1.approvalId}/approve`);
  assert.equal(bare.statusCode, 400);
  assert.equal(globalThis.__ops.length, 0, 'rien n\'est exécuté sans le secret');
  assert.equal((await w.api(w.op, 'POST', `/approvals/${a1.approvalId}/approve`, { secrets: { password: PW } })).statusCode, 200);

  const a2 = (await until(() => l.of('approval-required')[1])).payload;
  assert.equal(a2.secretsCached, true);
  assert.equal((await w.api(w.op, 'POST', `/approvals/${a2.approvalId}/approve`)).statusCode, 200);

  const a3 = (await until(() => l.of('approval-required')[2])).payload;
  assert.equal(a3.secretsCached, false);
  assert.equal((await w.api(w.op, 'POST', `/approvals/${a3.approvalId}/approve`)).statusCode, 400);
  assert.equal((await w.api(w.op, 'POST', `/approvals/${a3.approvalId}/reject`)).statusCode, 200);

  assert.equal((await done(l)).payload.status, 'done');
  assert.deepEqual(globalThis.__ops, [['login', 'nas.lan', PW], ['login', 'nas.lan', PW]]);
  const leaks = JSON.stringify([llmSrv.chats().map((c) => c.body), l.events, w.repos.events._all, [...w.db.collection('mod_ologicos_copilot_conversations').rows], [...w.db.collection('mod_ologicos_copilot_approvals').rows]]);
  assert.ok(!leaks.includes(PW));
});

test('approbation : refus (le LLM est informé), expiration, annulation', async () => {
  globalThis.__ops = [];
  process.env.OLOGICOS_COPILOT_APPROVAL_TTL_MS = '250';
  try {
    const w = await setup();
    globalThis.__ops = [];
    const llmSrv = await fakeLlm('openai', restartScript(w));
    const inst = await w.llm(llmSrv.url, 'openai');
    const l = await w.listen('op@x.io');

    // refus
    await w.chat(w.op, inst, 'Redémarre');
    const a1 = (await until(() => l.of('approval-required')[0])).payload;
    assert.equal((await w.api(w.op, 'POST', `/approvals/${a1.approvalId}/reject`)).statusCode, 200);
    await until(() => l.of('stream-done').length === 1);
    assert.equal(l.of('tool-result')[0].payload.status, 'rejected');
    assert.match(JSON.stringify(llmSrv.chats().at(-1).body), /rejected_by_admin/);
    assert.match(l.of('stream-chunk').map((e) => e.payload.text).join(''), /action annulée/);

    // expiration (TTL 250 ms)
    await w.chat(w.op, inst, 'Redémarre encore');
    await until(() => l.of('stream-done').length === 2);
    assert.ok(l.of('approval-resolved').some((e) => e.payload.decision === 'expired'));
    assert.match(JSON.stringify(llmSrv.chats().at(-1).body), /approval_expired/);
    assert.deepEqual(globalThis.__ops, [], 'jamais exécuté');
  } finally { delete process.env.OLOGICOS_COPILOT_APPROVAL_TTL_MS; }
});

test('approbation : outil non destructif dispensé seulement si la configuration le permet ; destructif toujours soumis', async () => {
  const w = await setup();
  const script = (r) => (r.toolResults.length === 0
    ? { tools: [{ name: 'ops_touch', args: { instanceId: w.prod.id } }, { name: 'ops_restart', args: { instanceId: w.prod.id } }] }
    : { text: 'fini' });
  const llmSrv = await fakeLlm('ollama', script);
  const inst = await w.llm(llmSrv.url, 'ollama', { requireApprovalForDangerousTools: false });
  const l = await w.listen('op@x.io');
  await w.chat(w.op, inst, 'go');
  const a = (await until(() => l.of('approval-required')[0])).payload;
  assert.equal(a.name, 'ops_restart', 'ops_touch exécuté sans approbation, ops_restart attend');
  assert.deepEqual(globalThis.__ops, [['touch', 'Prod']]);
  await w.api(w.op, 'POST', `/approvals/${a.approvalId}/reject`);
  await done(l);
});

test('politique globale : confirmDestructiveTools=false dispense les outils destructifs, sauf si l\'instance exige l\'approbation', async () => {
  const w = await setup();
  const script = (r) => (r.toolResults.length === 0 ? { tools: [{ name: 'ops_restart', args: { instanceId: w.prod.id } }] } : { text: 'fini' });
  const llmSrv = await fakeLlm('ollama', script);
  const off = await w.app.inject({ method: 'PATCH', url: '/api/system/settings', headers: w.admin, payload: { ai: { confirmDestructiveTools: false } } });
  assert.equal(off.statusCode, 200, off.body);
  // Instance sans exigence propre : l'outil destructif s'exécute sans approbation (réglage appliqué à chaud).
  const lax = await w.llm(llmSrv.url, 'ollama', { requireApprovalForDangerousTools: false });
  const l = await w.listen('op@x.io');
  await w.chat(w.op, lax, 'go');
  await done(l);
  assert.equal(l.of('approval-required').length, 0);
  assert.deepEqual(globalThis.__ops, [['restart', 'Prod']]);
  // Instance qui exige l'approbation : toujours soumise.
  globalThis.__ops = [];
  const strict = await w.llm(llmSrv.url, 'openai', { requireApprovalForDangerousTools: true });
  const llm2 = await fakeLlm('openai', script);
  await w.app.inject({ method: 'PATCH', url: `/api/instances/${strict.id}`, headers: w.admin, payload: { config: { baseUrl: llm2.url, apiKey: 'sk-test-KEY' } } });
  await w.chat(w.op, strict, 'go');
  const a = (await until(() => l.of('approval-required')[0])).payload;
  assert.equal(a.name, 'ops_restart');
  assert.deepEqual(globalThis.__ops, []);
  await w.api(w.op, 'POST', `/approvals/${a.approvalId}/reject`);
  // Politique rétablie (true) : destructif de nouveau soumis même avec une instance « laxiste ».
  await w.app.inject({ method: 'PATCH', url: '/api/system/settings', headers: w.admin, payload: { ai: { confirmDestructiveTools: true } } });
  const n = l.of('approval-required').length;
  await w.chat(w.op, lax, 'go');
  await until(() => l.of('approval-required').length > n);
  assert.deepEqual(globalThis.__ops, []);
});

test('annulation : arrêt du flux et des approbations en attente', async () => {
  const w = await setup();
  const llmSrv = await fakeLlm('ollama', () => ({ hang: true }));
  const inst = await w.llm(llmSrv.url, 'ollama');
  const l = await w.listen('op@x.io');
  const { runId, conversationId } = (await w.chat(w.op, inst, 'long')).json();
  await until(() => l.of('stream-chunk').length);
  assert.equal((await w.chat(w.op, inst, 'encore', { conversationId })).statusCode, 409); // un run par conversation
  assert.equal((await w.api(w.op2, 'POST', `/runs/${runId}/cancel`)).statusCode, 404);
  assert.equal((await w.api(w.op, 'POST', `/runs/${runId}/cancel`)).statusCode, 200);
  assert.equal((await done(l)).payload.status, 'cancelled');
  assert.equal((await w.api(w.op, 'GET', `/conversations/${conversationId}`)).json().messages.at(-1).status, 'cancelled');
});

test('rôles et politique : lecture seule pour viewer, liste noire de modules, inspecteur MCP', async () => {
  const w = await setup();
  const llmSrv = await fakeLlm('ollama', () => ({ text: 'ok' }));
  const inst = await w.llm(llmSrv.url, 'ollama');
  const lv = await w.listen('viewer@x.io');
  assert.equal((await w.chat(w.viewer, inst, 'diagnostic')).json().mode, 'readonly');
  await done(lv);
  const names = parseReq('ollama', llmSrv.chats()[0].body).toolNames;
  assert.ok(names.includes('ops_status') && !names.includes('ops_restart') && !names.includes('ops_touch'), 'viewer : outils en lecture seule');
  assert.match(parseReq('ollama', llmSrv.chats()[0].body).system, /READ-ONLY MODE/);

  // politique (admin)
  assert.equal((await w.api(w.op, 'PUT', '/tools/policy', { deniedModules: ['ops'], deniedTools: [] })).statusCode, 403);
  assert.equal((await w.api(w.admin, 'PUT', '/tools/policy', { deniedModules: ['ops'], deniedTools: ['ologicos_get_recent_events'] })).statusCode, 200);
  const cat = (await w.api(w.admin, 'GET', '/tools')).json();
  assert.equal(cat.tools.find((t) => t.name === 'ops_status').allowed, false);
  assert.equal(cat.tools.find((t) => t.name === 'ops_status').deniedBy, 'policy_module');
  assert.ok(cat.activeCount > 0 && cat.modules.find((m) => m.id === 'ops').denied);
  const lo = await w.listen('op@x.io');
  await w.chat(w.op, inst, 'x', { disabledModules: ['core'] });
  await done(lo);
  const n2 = parseReq('ollama', llmSrv.chats().at(-1).body).toolNames;
  assert.ok(!n2.some((n) => n.startsWith('ops_')) && !n2.includes('ologicos_get_recent_events') && n2.includes('ologicos_list_instances'));

  // inspecteur MCP : admin seulement, confirmation pour les outils modificateurs
  const t = (h, name, body) => w.api(h, 'POST', `/tools/${name}/test`, body);
  assert.equal((await t(w.op, 'ops_status', { args: { instanceId: w.prod.id } })).statusCode, 403);
  const ro = (await t(w.admin, 'ops_status', { args: { instanceId: w.prod.id } })).json();
  assert.equal(ro.isError, false); assert.doesNotMatch(ro.result, new RegExp(SECRET));
  assert.equal((await t(w.admin, 'ops_restart', { args: { instanceId: w.prod.id } })).statusCode, 409);
  assert.equal((await t(w.admin, 'ops_restart', { args: { instanceId: w.prod.id }, confirm: true })).json().isError, false);
  assert.equal((await t(w.admin, 'nope_tool', {})).statusCode, 404);
  assert.equal((await t(w.admin, 'ologicos_copilot_ask_diagnostic', {})).statusCode, 404);
});

test('boucle bornée : maxToolIterations puis réponse sans outils', async () => {
  const w = await setup();
  const llmSrv = await fakeLlm('openai', (r) => (r.toolNames.length ? { text: '…', tools: [{ name: 'ops_status', args: { instanceId: w.prod.id } }] } : { text: 'Synthèse finale.' }));
  const inst = await w.llm(llmSrv.url, 'openai', { maxToolIterations: 2 });
  const l = await w.listen('admin@x.io');
  await w.chat(w.admin, inst, 'boucle');
  const end = await done(l);
  assert.equal(end.payload.status, 'limit');
  assert.equal(l.of('tool-executing').length, 2);
  const chats = llmSrv.chats();
  assert.equal(chats.length, 3); assert.equal(chats.at(-1).body.tools, undefined);
  assert.match(JSON.stringify(chats.at(-1).body), /budget is exhausted/);
});

test('erreurs fournisseur : codes seulement, jamais le texte brut', async () => {
  const w = await setup();
  const bad = await fakeLlm('ollama', () => ({}), { chatStatus: 401, chatBody: { error: 'invalid key sk-LEAK' } });
  const inst = await w.llm(bad.url, 'ollama');
  const l = await w.listen('admin@x.io');
  await w.chat(w.admin, inst, 'x');
  const end = await done(l);
  assert.equal(end.payload.status, 'error'); assert.equal(end.payload.errorCode, 'AUTH');
  assert.equal(l.of('error')[0].payload.code, 'AUTH');
  assert.doesNotMatch(JSON.stringify(l.events), /sk-LEAK/);
  const conv = (await w.api(w.admin, 'GET', '/conversations')).json().conversations[0];
  assert.equal(conv.status, 'error');
});

test('conversations : propriétaire seulement, suppression, validation des entrées', async () => {
  const w = await setup();
  const llmSrv = await fakeLlm('ollama', () => ({ text: 'salut' }));
  const inst = await w.llm(llmSrv.url, 'ollama');
  const l = await w.listen('op@x.io');
  const { conversationId } = (await w.chat(w.op, inst, 'Bonjour le monde')).json();
  await done(l);
  assert.equal((await w.api(w.op2, 'GET', `/conversations/${conversationId}`)).statusCode, 404);
  assert.equal((await w.chat(w.op2, inst, 'x', { conversationId })).statusCode, 404);
  assert.equal((await w.api(w.op2, 'DELETE', `/conversations/${conversationId}`)).statusCode, 404);
  assert.equal((await w.api(w.op2, 'GET', '/conversations')).json().conversations.length, 0);
  assert.equal((await w.api(w.admin, 'GET', '/conversations?all=true')).json().conversations.length, 1);
  assert.equal((await w.chat(w.op, inst, '   ')).statusCode, 400);
  assert.equal((await w.chat(w.op, inst, 'a'.repeat(9000))).statusCode, 400);
  assert.equal((await w.chat(w.op, w.prod, 'x')).statusCode, 404); // instance d'un autre module
  assert.equal((await w.api(w.op, 'DELETE', `/conversations/${conversationId}`)).statusCode, 200);
  assert.equal((await w.api(w.op, 'GET', `/conversations/${conversationId}`)).statusCode, 404);
});

// ── Test de connexion ───────────────────────────────────────────────────────────────────────────────────
test('test-connection : modèle, tool-calling, erreurs, secret stocké réutilisé', async () => {
  const w = await setup();
  const probe = (r) => (r.toolNames.includes('probe') ? { tools: [{ name: 'probe', args: { value: 'ok' } }] } : { text: 'x' });
  for (const kind of ['ollama', 'openai', 'anthropic']) {
    const srv = await fakeLlm(kind, probe, { models: ['m', 'autre'] });
    const cfg = { providerType: { ollama: 'ollama', openai: 'openai-compatible', anthropic: 'anthropic' }[kind], baseUrl: srv.url, modelName: 'm', apiKey: 'k' };
    const r = (await w.api(w.admin, 'POST', '/test-connection', { config: cfg })).json();
    assert.deepEqual([r.ok, r.reachable, r.modelFound, r.toolCalling], [true, true, true, true], kind);
    assert.deepEqual(r.models.map((m) => m.replace(/:latest$/, '')).sort(), ['autre', 'm']);
    const miss = (await w.api(w.admin, 'POST', '/test-connection', { config: { ...cfg, modelName: 'absent' } })).json();
    assert.deepEqual([miss.ok, miss.modelFound, miss.code], [false, false, 'MODEL_NOT_FOUND']);
  }
  const noTools = await fakeLlm('ollama', () => ({}), { chatStatus: 400, chatBody: { error: 'registry.ollama.ai/library/gemma does not support tools' } });
  const nt = (await w.api(w.admin, 'POST', '/test-connection', { config: { providerType: 'ollama', baseUrl: noTools.url, modelName: 'm' } })).json();
  assert.deepEqual([nt.ok, nt.reachable, nt.toolCalling, nt.code], [false, true, false, 'TOOLS_UNSUPPORTED']);
  const noCall = await fakeLlm('ollama', () => ({ text: 'pas d\'outil' }));
  assert.equal((await w.api(w.admin, 'POST', '/test-connection', { config: { providerType: 'ollama', baseUrl: noCall.url, modelName: 'm' } })).json().code, 'TOOLS_NOT_USED');
  const auth = await fakeLlm('openai', () => ({}), { tagsStatus: 401 });
  assert.equal((await w.api(w.admin, 'POST', '/test-connection', { config: { providerType: 'openai-compatible', baseUrl: auth.url, modelName: 'm' } })).json().code, 'AUTH');
  assert.equal((await w.api(w.admin, 'POST', '/test-connection', { config: { providerType: 'ollama', baseUrl: 'ftp://x', modelName: 'm' } })).json().code, 'invalid_base_url');
  assert.equal((await w.api(w.admin, 'POST', '/test-connection', { config: { providerType: 'ollama', baseUrl: 'http://127.0.0.1:1', modelName: 'm' } })).json().code, 'CONNECT');
  assert.equal((await w.api(w.op, 'POST', '/test-connection', { config: {} })).statusCode, 403);

  // clé stockée réutilisée seulement si baseUrl inchangée
  const srv = await fakeLlm('openai', probe);
  const inst = await w.llm(srv.url, 'openai');
  const same = (await w.api(w.admin, 'POST', '/test-connection', { instanceId: inst.id, config: { providerType: 'openai-compatible', baseUrl: srv.url, modelName: 'm', apiKey: '********' } })).json();
  assert.equal(same.ok, true);
  assert.equal(srv.reqs.at(-1).headers.authorization, 'Bearer sk-test-KEY');
  const other = await fakeLlm('openai', probe);
  await w.api(w.admin, 'POST', '/test-connection', { instanceId: inst.id, config: { providerType: 'openai-compatible', baseUrl: other.url, modelName: 'm', apiKey: '********' } });
  assert.equal(other.reqs.at(-1).headers.authorization, undefined, 'clé stockée jamais envoyée vers une autre URL');
});

// ── Exposition MCP ──────────────────────────────────────────────────────────────────────────────────────
test('MCP ologicos_copilot_ask_diagnostic : lecture seule, rapport synthétique', async () => {
  const w = await setup();
  const llmSrv = await fakeLlm('ollama', (r) => (r.toolResults.length === 0
    ? { tools: [{ name: 'ops_status', args: { instanceId: w.prod.id } }] }
    : { text: 'Rapport : Prod est sain.' }));
  const inst = await w.llm(llmSrv.url, 'ollama');
  const c = await w.client();
  const tools = (await c.listTools()).tools;
  const t = tools.find((x) => x.name === 'ologicos_copilot_ask_diagnostic');
  assert.ok(t); assert.equal(t.annotations.readOnlyHint, true);
  const r = await c.callTool({ name: 'ologicos_copilot_ask_diagnostic', arguments: { instanceId: inst.id, question: 'Prod va-t-il bien ?', language: 'en' } });
  assert.ok(!r.isError, JSON.stringify(r));
  const out = JSON.parse(r.content[0].text);
  assert.equal(out.report, 'Rapport : Prod est sain.'); assert.deepEqual(out.toolsUsed, ['ops_status']);
  const names = parseReq('ollama', llmSrv.chats()[0].body).toolNames;
  assert.ok(names.includes('ops_status') && !names.includes('ops_restart') && !names.includes('ops_touch'), 'catalogue en lecture seule');
  assert.match(parseReq('ollama', llmSrv.chats()[0].body).system, /English/);
  // clé MCP en lecture seule : l'outil reste appelable (il est readOnly)
  const key = (await w.app.inject({ method: 'POST', url: '/api/mcp-keys', headers: w.admin, payload: { name: 'ro', modules: ['ologicos-copilot'] } })).json().key;
  const c2 = await w.client(key);
  assert.ok((await c2.listTools()).tools.some((x) => x.name === 'ologicos_copilot_ask_diagnostic'));
});

// ── Pipeline en 2 étapes : routeur d'intention + spécialiste ────────────────────────────────────────────
const isRouter = (r) => /intent router/.test(r.system ?? '');
const routeJson = (o) => ({ text: JSON.stringify({ specialist: 'general', tools: [], reasoning: 'r', confidence: 0.9, ...o }) });

test('normalizeConfig : routage activé par défaut, modèle de routage = modèle principal, clés isolées', () => {
  const c = normalizeConfig({ baseUrl: 'http://a', modelName: 'big', apiKey: 'K', temperature: 0.8 });
  assert.equal(c.routingEnabled, true); assert.equal(c.intentSameAsMain, true);
  assert.deepEqual([c.intent.modelName, c.intent.temperature, c.intent.timeoutMs, c.intent.apiKey], ['big', 0.1, 10000, 'K']);
  const d = normalizeConfig({ baseUrl: 'http://a', modelName: 'big', apiKey: 'K', intentSameAsMain: false, intentBaseUrl: 'http://b', intentModelName: 'small', intentTemperature: 5, intentTimeoutSec: 99 });
  assert.deepEqual([d.intent.baseUrl, d.intent.modelName, d.intent.temperature, d.intent.timeoutMs], ['http://b', 'small', 0.1, 30000]);
  assert.equal(d.intent.apiKey, undefined, 'la clé principale ne part jamais vers un autre hôte');
});

test('pipeline : seuls les outils retenus sont chargés, prompt du spécialiste, étapes diffusées', async () => {
  const w = await setup();
  const llmSrv = await fakeLlm('ollama', (r) => {
    if (isRouter(r)) return routeJson({ specialist: 'infra', tools: ['ops_status', 'ghost_tool'], reasoning: 'état serveur' });
    return r.toolResults.length === 0 ? { tools: [{ name: 'ops_status', args: { instanceId: w.prod.id } }] } : { text: 'Tout va bien.' };
  });
  const inst = await w.llm(llmSrv.url, 'ollama', { routingEnabled: true });
  const l = await w.listen('admin@x.io');
  await w.chat(w.admin, inst, 'État du serveur ?');
  assert.equal((await done(l)).payload.status, 'done');
  const [routerReq, execReq] = llmSrv.chats();
  assert.deepEqual(parseReq('ollama', routerReq.body).toolNames, [], 'le routeur ne reçoit aucun schéma d\'outil');
  assert.match(parseReq('ollama', routerReq.body).system, /ops_status/);
  const names = parseReq('ollama', execReq.body).toolNames;
  assert.ok(names.includes('ops_status') && names.includes('ologicos_list_instances') && names.includes('copilot_request_tools'));
  assert.ok(!names.includes('ops_restart') && !names.includes('ops_touch') && !names.includes('ghost_tool'));
  assert.match(parseReq('ollama', execReq.body).system, /infrastructure, virtualisation and containers expert/);
  const steps = l.of('pipeline-step').map((e) => e.payload);
  const intent = steps.find((s) => s.step === 'intent' && s.status === 'ok');
  assert.equal(intent.specialistId, 'infra'); assert.ok(intent.total > intent.loaded); assert.deepEqual(intent.tools.slice(-1), ['ops_status']); assert.equal(intent.reasoning, 'état serveur');
  assert.ok(steps.some((s) => s.step === 'specialist' && s.specialistId === 'infra'));
  const syn = steps.findLast((s) => s.step === 'synthesis'); assert.equal(syn.status, 'ok'); assert.equal(typeof syn.durationMs, 'number');
  const conv = (await w.api(w.admin, 'GET', `/conversations/${(await w.api(w.admin, 'GET', '/conversations')).json().conversations[0].id}`)).json();
  assert.equal(conv.messages[1].parts[0].type, 'pipeline');
  assert.doesNotMatch(JSON.stringify(conv), new RegExp(SECRET));
});

test('pipeline : JSON invalide, timeout ou erreur du routeur → repli general + outils de base, jamais bloquant', async () => {
  const w = await setup();
  const llmSrv = await fakeLlm('ollama', (r) => (isRouter(r) ? { text: 'je ne sais pas faire du JSON' } : { text: 'Réponse quand même.' }));
  const inst = await w.llm(llmSrv.url, 'ollama', { routingEnabled: true });
  const l = await w.listen('admin@x.io');
  await w.chat(w.admin, inst, 'Question');
  assert.equal((await done(l)).payload.status, 'done');
  const intent = l.of('pipeline-step').map((e) => e.payload).find((s) => s.step === 'intent' && s.status === 'fallback');
  assert.equal(intent.reason, 'INTENT_INVALID_JSON'); assert.equal(intent.specialistId, 'general');
  const names = parseReq('ollama', llmSrv.chats()[1].body).toolNames;
  assert.ok(!names.includes('ops_status') && names.includes('ologicos_list_modules'));

  // Délai dépassé (routeur muet) : repli sur INTENT_TIMEOUT, la réponse principale part quand même.
  const slow = await fakeLlm('openai', (r) => (isRouter(r) ? { hang: true } : { text: 'ok' }));
  const inst2 = await w.llm(slow.url, 'openai', { routingEnabled: true, intentTimeoutSec: 3 });
  const n = l.of('stream-done').length;
  await w.chat(w.admin, inst2, 'Autre question');
  await until(() => l.of('stream-done').length === n + 1, 10_000);
  assert.ok(l.of('pipeline-step').some((e) => e.payload.step === 'intent' && e.payload.reason === 'INTENT_TIMEOUT'));
});

test('pipeline : un outil non chargé est refusé ; copilot_request_tools charge des outils autorisés, l\'approbation reste exigée', async () => {
  const w = await setup();
  const llmSrv = await fakeLlm('ollama', (r) => {
    if (isRouter(r)) return routeJson({ tools: ['ops_status'] });
    if (r.toolResults.length === 0) return { tools: [{ name: 'ops_restart', args: { instanceId: w.prod.id } }] };
    if (r.toolResults.length === 1) return { tools: [{ name: 'copilot_request_tools', args: { tools: ['ops_restart', 'ologicos_copilot_ask_diagnostic'] } }] };
    if (r.toolResults.length === 2) return { tools: [{ name: 'ops_restart', args: { instanceId: w.prod.id } }] };
    return { text: 'fini' };
  });
  const inst = await w.llm(llmSrv.url, 'ollama', { routingEnabled: true });
  const l = await w.listen('admin@x.io');
  await w.chat(w.admin, inst, 'Redémarre');
  const ap = await until(() => l.of('approval-required')[0]);
  assert.equal(globalThis.__ops.length, 0, 'rien n\'a été exécuté avant approbation, ni pour l\'outil non chargé');
  const first = l.of('tool-result')[0].payload; assert.equal(first.status, 'error'); assert.match(first.result, /unknown_or_disabled_tool/);
  const loaded = JSON.parse(l.of('tool-result')[1].payload.result).loaded; assert.deepEqual(loaded, ['ops_restart']);
  assert.equal((await w.api(w.admin, 'POST', `/approvals/${ap.payload.approvalId}/approve`)).statusCode, 200);
  assert.equal((await done(l)).payload.status, 'done');
  assert.deepEqual(globalThis.__ops, [['restart', 'Prod']]);
});

test('session : les outils chargés restent actifs aux messages suivants, droits recalculés à chaque tour', async () => {
  const w = await setup();
  let turn = 0;
  const llmSrv = await fakeLlm('ollama', (r) => {
    if (isRouter(r)) {
      turn += 1;
      if (turn === 1) return routeJson({ specialist: 'infra', tools: ['ops_status'] });
      if (turn === 2) return routeJson({ specialist: 'database', tools: [] }); // suite : aucun nouvel outil, spécialiste différent
      return { text: 'pas du JSON' }; // routeur en échec au 3e tour
    }
    return { text: 'ok' };
  });
  const inst = await w.llm(llmSrv.url, 'ollama', { routingEnabled: true });
  const l = await w.listen('admin@x.io');
  const { conversationId } = (await w.chat(w.admin, inst, 'État du serveur ?')).json();
  await until(() => l.of('stream-done').length === 1);
  await w.chat(w.admin, inst, 'Et ensuite ?', { conversationId });
  await until(() => l.of('stream-done').length === 2);
  await w.chat(w.admin, inst, 'Encore', { conversationId });
  await until(() => l.of('stream-done').length === 3);
  const chats = llmSrv.chats();
  const routerReq2 = parseReq('ollama', chats[2].body);
  assert.match(routerReq2.system, /already loaded[^\n]*ops_status/i);
  assert.match(routerReq2.lastUser, /Last assistant answer: ok/);
  assert.ok(parseReq('ollama', chats[3].body).toolNames.includes('ops_status'), 'tour 2 : outil de session conservé sans nouveau routage');
  assert.match(parseReq('ollama', chats[3].body).system, /infrastructure, virtualisation and containers expert/, 'consignes du spécialiste précédent conservées');
  assert.ok(parseReq('ollama', chats[5].body).toolNames.includes('ops_status'), 'tour 3 : repli du routeur, outils de session conservés');
  const conv = (await w.api(w.admin, 'GET', `/conversations/${conversationId}`)).json();
  assert.deepEqual(conv.sessionTools, ['ops_status']);
  assert.deepEqual(conv.specialistIds, ['infra', 'database']);

  // Politique : un outil interdit disparaît de la session au tour suivant.
  assert.equal((await w.api(w.admin, 'PUT', '/tools/policy', { deniedModules: ['ops'], deniedTools: [] })).statusCode, 200);
  await w.chat(w.admin, inst, 'Encore une', { conversationId });
  await until(() => l.of('stream-done').length === 4);
  assert.ok(!parseReq('ollama', llmSrv.chats().at(-1).body).toolNames.includes('ops_status'));
});

test('contrôle préalable : instanceId inventé et argument requis manquant refusés AVANT toute approbation', async () => {
  const w = await setup();
  const llmSrv = await fakeLlm('ollama', (r) => {
    if (isRouter(r)) return routeJson({ tools: ['ops_status', 'ops_restart'] });
    if (r.toolResults.length === 0) return { tools: [{ name: 'ops_restart', args: { instanceId: '6b213ff690e3380fabe0f190' } }] };
    if (r.toolResults.length === 1) return { tools: [{ name: 'ops_status', args: { instanceId: w.prod.id } }] };
    return { text: 'fini' };
  });
  const inst = await w.llm(llmSrv.url, 'ollama', { routingEnabled: true });
  const l = await w.listen('admin@x.io');
  await w.chat(w.admin, inst, 'Redémarre');
  assert.equal((await done(l)).payload.status, 'done');
  assert.equal(l.of('approval-required').length, 0, 'aucune carte d\'approbation pour un instanceId inexistant');
  assert.equal(globalThis.__ops.length, 0);
  const first = l.of('tool-result')[0].payload;
  assert.equal(first.status, 'error'); assert.match(first.result, /unknown_instance/); assert.ok(first.result.includes(w.prod.id), 'les instances valides du module sont proposées');
  assert.equal(l.of('tool-result')[1].payload.status, 'ok');
});

test('recettes : « environnement de test » charge tous les outils de la chaîne et injecte les étapes (routeur ou repli par mots-clés)', async () => {
  const w = await setup();
  const llmSrv = await fakeLlm('ollama', (r) => {
    if (isRouter(r)) return /Montage/.test(r.lastUser ?? '') ? { text: 'pas du JSON' } : routeJson({ specialist: 'infra', recipe: 'provision-test-service', tools: [] });
    return { text: 'ok' };
  });
  const inst = await w.llm(llmSrv.url, 'ollama', { routingEnabled: true });
  const l = await w.listen('admin@x.io');
  await w.chat(w.admin, inst, 'Je veux un environnement de test pour une base');
  await until(() => l.of('stream-done').length === 1);
  const [routerReq, execReq] = llmSrv.chats();
  assert.match(parseReq('ollama', routerReq.body).system, /Recipes[^]*provision-test-service/);
  const names = parseReq('ollama', execReq.body).toolNames;
  for (const n of ['core_get_module_provisioning', 'core_generate_secret', 'core_get_module_schema', 'core_create_instance']) assert.ok(names.includes(n), n);
  assert.match(parseReq('ollama', execReq.body).system, /Recipe "provision-test-service"/);
  assert.equal(l.of('pipeline-step').map((e) => e.payload).find((s) => s.step === 'intent' && s.status === 'ok').recipe, 'provision-test-service');

  // Routeur en échec : la détection par mots-clés active quand même la recette.
  await w.chat(w.admin, inst, 'Montage d\'un bac à sable pour tester');
  await until(() => l.of('stream-done').length === 2);
  const fb = l.of('pipeline-step').map((e) => e.payload).find((s) => s.step === 'intent' && s.status === 'fallback');
  assert.equal(fb.recipe, 'provision-test-service'); assert.equal(fb.specialistId, 'infra');
  assert.ok(parseReq('ollama', llmSrv.chats().at(-1).body).toolNames.includes('core_create_instance'));
});

test('test à blanc : un appel invalide n\'ouvre JAMAIS de demande d\'approbation, l\'appel corrigé oui', async () => {
  const w = await setup();
  const llmSrv = await fakeLlm('ollama', (r) => {
    if (isRouter(r)) return routeJson({ tools: ['core_create_instance'] });
    const n = r.toolResults.length;
    if (n === 0) return { tools: [{ name: 'core_create_instance', args: { moduleId: 'ops', name: 'Neuf', config: { host: 'h9' }, secret: 'x' } }] }; // propriété en trop
    if (n === 1) return { tools: [{ name: 'core_create_instance', args: { moduleId: 'ops', name: 'Neuf', config: { bogus: 1 } } }] }; // config invalide
    if (n === 2) return { tools: [{ name: 'core_create_instance', args: { moduleId: 'ops', name: 'Neuf', config: { host: 'h9' } } }] }; // correct
    return { text: 'fini' };
  });
  const inst = await w.llm(llmSrv.url, 'ollama', { routingEnabled: true });
  const l = await w.listen('admin@x.io');
  await w.chat(w.admin, inst, 'Ajoute une instance ops');
  const ap = await until(() => l.of('approval-required')[0]);
  const results = l.of('tool-result').map((e) => e.payload);
  assert.equal(results.length, 2, 'deux échecs avant la première (et seule) demande d\'approbation');
  assert.match(results[0].result, /invalid_call[^]*propriété inconnue \\"secret\\"/);
  assert.match(results[1].result, /invalid_call[^]*champ inconnu/);
  assert.equal(l.of('approval-required').length, 1);
  assert.equal((await w.api(w.admin, 'POST', `/approvals/${ap.payload.approvalId}/approve`)).statusCode, 200);
  assert.equal((await done(l)).payload.status, 'done');
});

test('pipeline : modèle de routage dédié (autre serveur), mode lecture seule sans outil modificateur', async () => {
  const w = await setup();
  const mainSrv = await fakeLlm('ollama', () => ({ text: 'Synthèse.' }));
  const routerSrv = await fakeLlm('ollama', () => routeJson({ tools: ['ops_status', 'ops_restart'] }));
  const inst = await w.llm(mainSrv.url, 'ollama', { routingEnabled: true, intentSameAsMain: false, intentBaseUrl: routerSrv.url, intentModelName: 'tiny', intentApiKey: 'sk-router' });
  const l = await w.listen('viewer@x.io');
  await w.chat(w.viewer, inst, 'Salut');
  assert.equal((await done(l)).payload.status, 'done');
  assert.equal(routerSrv.chats().length, 1); assert.equal(mainSrv.chats().length, 1);
  assert.equal(routerSrv.chats()[0].body.model, 'tiny'); assert.equal(routerSrv.chats()[0].headers.authorization, 'Bearer sk-router');
  assert.equal(mainSrv.chats()[0].body.model, 'm');
  const names = parseReq('ollama', mainSrv.chats()[0].body).toolNames;
  assert.ok(names.includes('ops_status') && !names.includes('ops_restart'), 'viewer : outil modificateur jamais exposé même si le routeur le demande');
});

test('spécialistes : lecture tous rôles, écriture admin, addendum injecté dans le prompt', async () => {
  const w = await setup();
  assert.equal((await w.api(w.op, 'PUT', '/specialists', { items: { network: { enabled: false } } })).statusCode, 403);
  assert.equal((await w.api(w.admin, 'PUT', '/specialists', { items: { nope: { enabled: false } } })).statusCode, 400);
  assert.equal((await w.api(w.admin, 'PUT', '/specialists', { items: { general: { enabled: false }, infra: { addendum: 'Toujours citer le nœud.' } } })).statusCode, 200);
  const adm = (await w.api(w.admin, 'GET', '/specialists')).json().specialists;
  assert.equal(adm.find((s) => s.id === 'general').enabled, true); assert.equal(adm.find((s) => s.id === 'infra').addendum, 'Toujours citer le nœud.');
  assert.equal((await w.api(w.op, 'GET', '/specialists')).json().specialists.find((s) => s.id === 'infra').addendum, undefined);
  const llmSrv = await fakeLlm('ollama', (r) => (isRouter(r) ? routeJson({ specialist: 'infra', tools: ['ops_status'] }) : { text: 'ok' }));
  const inst = await w.llm(llmSrv.url, 'ollama', { routingEnabled: true });
  const l = await w.listen('admin@x.io');
  await w.chat(w.admin, inst, 'x');
  await done(l);
  assert.match(parseReq('ollama', llmSrv.chats()[1].body).system, /Toujours citer le nœud\./);
});

test('test-connection du routeur : sonde JSON, secret du routeur jamais renvoyé', async () => {
  const w = await setup();
  const good = await fakeLlm('ollama', () => routeJson({}), { models: ['tiny'] });
  const r = await w.api(w.admin, 'POST', '/test-connection', { target: 'intent', config: { providerType: 'ollama', baseUrl: 'http://127.0.0.1:1', modelName: 'm', intentSameAsMain: false, intentBaseUrl: good.url, intentModelName: 'tiny' } });
  assert.equal(r.json().ok, true, r.body); assert.equal(r.json().jsonOutput, true); assert.doesNotMatch(r.body, /sk-/);
  const bad = await fakeLlm('ollama', () => ({ text: 'bla' }), { models: ['tiny'] });
  const r2 = await w.api(w.admin, 'POST', '/test-connection', { target: 'intent', config: { providerType: 'ollama', baseUrl: 'http://127.0.0.1:1', modelName: 'm', intentSameAsMain: false, intentBaseUrl: bad.url, intentModelName: 'tiny' } });
  assert.equal(r2.json().ok, false); assert.equal(r2.json().code, 'INTENT_INVALID_JSON');
});

test('session : fusion récence-d\'abord plafonnée, outils de base et virtuel jamais mémorisés', async () => {
  const { mergeSessionTools } = await import('../../../modules/ologicos-copilot/backend/agent.js');
  assert.deepEqual(mergeSessionTools(['a', 'b', 'c'], ['b', 'd']), ['a', 'c', 'b', 'd']);
  assert.deepEqual(mergeSessionTools(['a', 'b', 'c'], ['d'], 3), ['b', 'c', 'd']);
  assert.deepEqual(mergeSessionTools([], ['ologicos_list_instances', 'copilot_request_tools', 'x']), ['x']);
});

test('recettes de modules : fusion avec la recette intégrée, spécialiste dérivé, déclencheur le plus long, entrées invalides ignorées', async () => {
  const { buildRecipes, detectRecipe } = await import('../../../modules/ologicos-copilot/backend/recipes.js');
  const declared = [
    { id: 'a.diag', moduleId: 'a', category: 'database', description: 'Diag', triggers: ['base lente', 'base de données lente'], tools: ['a_health'], steps: ['one', 'two'] },
    { id: 'provision-test-service', moduleId: 'x', triggers: ['sandbox'], tools: [], steps: [] },
    { id: 'bad', steps: 'pas un tableau', tools: [] },
  ];
  const rec = buildRecipes(declared, (r) => (r.category === 'database' ? 'database' : 'general'));
  assert.equal(rec['a.diag'].specialist, 'database');
  assert.match(rec['a.diag'].steps, /Recipe "a\.diag"[^]*1\. one\n2\. two/);
  assert.equal(rec['provision-test-service'].specialist, 'infra', 'la recette intégrée n\'est pas écrasée');
  assert.equal(rec.bad, undefined);
  assert.equal(detectRecipe('ma base de données lente', rec), 'a.diag');
  assert.equal(detectRecipe('bac à sable pour tester', rec), 'provision-test-service');
  assert.equal(detectRecipe('bonjour', rec), null);
});

test('prompts rapides : propres à chaque utilisateur, validés, réinitialisables', async () => {
  const w = await setup();
  const items = [{ label: 'Disques', text: 'État des disques ?' }];
  assert.equal((await w.api(w.op, 'GET', '/prompts')).json().items, null);
  assert.equal((await w.api(w.op, 'PUT', '/prompts', { items })).statusCode, 200);
  assert.deepEqual((await w.api(w.op, 'GET', '/prompts')).json().items, items);
  assert.equal((await w.api(w.admin, 'GET', '/prompts')).json().items, null);
  assert.equal((await w.api(w.op, 'PUT', '/prompts', { items: [{ label: '   ', text: 'x' }] })).statusCode, 400);
  assert.equal((await w.api(w.op, 'PUT', '/prompts', { items: [{ label: 'a', text: 'x'.repeat(2001) }] })).statusCode, 400);
  assert.equal((await w.api(w.op, 'PUT', '/prompts', { items: null })).statusCode, 200);
  assert.equal((await w.api(w.op, 'GET', '/prompts')).json().items, null);
});
