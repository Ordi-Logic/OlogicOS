import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { MAX_BYTES, readText, replaceText, saveText } from './files.js';
import { createMcp } from './mcp.js';
import { createRoutes } from './routes.js';

const fail = (code) => Object.assign(new Error(code), { code });
function memory(initial = {}, access = 'write') {
  const files = new Map(Object.entries(initial).map(([k, v]) => [k, Buffer.from(v)]));
  return {
    files, ref: 'test:1', access,
    read: async (p) => {
      if (!files.has(p)) throw fail('NOT_FOUND');
      return { stream: Readable.from([files.get(p)]), size: files.get(p).length };
    },
    write: async (p, stream, { overwrite }) => {
      if (files.has(p) && !overwrite) throw fail('EXISTS');
      const chunks = [];
      for await (const c of stream) chunks.push(Buffer.from(c));
      files.set(p, Buffer.concat(chunks));
    },
    listAll: async () => [],
    close: async () => {},
  };
}
const rejects = (promise, code) => assert.rejects(promise, (e) => e.code === code);

test('lecture : contenu exact, BOM et CRLF compris', async () => {
  const h = memory({ a: '\uFEFFé\r\nb' });
  assert.equal((await readText(h, 'a')).content, '\uFEFFé\r\nb');
});

test('lecture : binaire, autre encodage et fichier trop gros refusés', async () => {
  const h = memory({ nul: Buffer.from([65, 0, 66]), latin1: Buffer.from([0xe9]), big: Buffer.alloc(MAX_BYTES + 1, 97) });
  await rejects(readText(h, 'nul'), 'UNSUPPORTED');
  await rejects(readText(h, 'latin1'), 'UNSUPPORTED');
  await rejects(readText(h, 'big'), 'TOO_LARGE');
});

test('enregistrement : empreinte à jour acceptée, empreinte périmée refusée sans écrire', async () => {
  const h = memory({ a: 'v1' });
  const { hash } = await readText(h, 'a');
  const saved = await saveText(h, 'a', 'v2', { baseHash: hash });
  await rejects(saveText(h, 'a', 'v3', { baseHash: hash }), 'CONFLICT');
  assert.equal(h.files.get('a').toString(), 'v2');
  await saveText(h, 'a', 'v3', { baseHash: saved.hash });
  assert.equal(h.files.get('a').toString(), 'v3');
});

test('enregistrement : deux écritures simultanées depuis la même version, une seule passe', async () => {
  const h = memory({ a: 'v1' });
  const { hash } = await readText(h, 'a');
  const r = await Promise.allSettled([saveText(h, 'a', 'x', { baseHash: hash }), saveText(h, 'a', 'y', { baseHash: hash })]);
  assert.deepEqual(r.map((x) => x.status), ['fulfilled', 'rejected']);
  assert.equal(r[1].reason.code, 'CONFLICT');
});

test('enregistrement : fichier supprimé = conflit ; création sur un nom pris = EXISTS ; force écrase', async () => {
  const h = memory({ a: 'v1' });
  await rejects(saveText(h, 'gone', 'x', { baseHash: 'f'.repeat(64) }), 'CONFLICT');
  await rejects(saveText(h, 'a', 'x', { create: true }), 'EXISTS');
  await rejects(saveText(h, 'a', 'x'), 'INVALID_INPUT');
  await saveText(h, 'a', 'x', { force: true });
  assert.equal(h.files.get('a').toString(), 'x');
});

test('remplacement : unique seulement', async () => {
  const h = memory({ a: 'port: 80\nhost: a\nalt: a\n' });
  await rejects(replaceText(h, 'a', 'absent', 'x'), 'NO_MATCH');
  await rejects(replaceText(h, 'a', ': a', 'x'), 'AMBIGUOUS');
  await replaceText(h, 'a', 'port: 80', 'port: $&');
  assert.equal(h.files.get('a').toString(), 'port: $&\nhost: a\nalt: a\n');
});

test('MCP : l’appelant est marqué ai, ouvre en écriture et journalise sans contenu', async () => {
  const h = memory({ a: 'secret=old' });
  const opened = []; const emitted = [];
  const ctx = {
    principal: { role: 'operator' },
    storage: { open: async (...args) => { opened.push(args); return h; } },
    events: { emit: (type, payload) => emitted.push({ type, payload }) },
  };
  await createMcp().replaceText({ storage: 'test:1', path: 'a', find: 'old', replace: 'hunter2' }, ctx);
  assert.deepEqual(opened, [[{ role: 'operator', ai: true }, 'test:1', { write: true }]]);
  assert.deepEqual(emitted, [{ type: 'file-editor.save', payload: { storage: 'test:1', path: 'a', by: 'mcp' } }]);
});

test('routes : rôles exigés, écriture ouverte avec write, codes d’erreur génériques', async () => {
  const routes = {}; const opened = [];
  let open = async () => memory({ a: 'v1' });
  await createRoutes({
    router: {
      requireRole: (...roles) => roles,
      get: (p, opts, fn) => { routes[`GET ${p}`] = { opts, fn }; },
      put: (p, opts, fn) => { routes[`PUT ${p}`] = { opts, fn }; },
    },
    storage: { open: (caller, ref, opts) => { opened.push({ caller, ref, opts }); return open(); }, list: async () => [] },
    events: { emit: () => {} },
  });
  for (const r of Object.values(routes)) assert.deepEqual(r.opts.preHandler, ['admin', 'operator']);
  const reply = { code(n) { this.status = n; return this; }, send(b) { return { status: this.status, ...b }; } };
  const put = () => routes['PUT /fs/file'].fn({ currentUser: { role: 'operator', id: 'u1' }, body: { storage: 's', path: 'a', content: 'x', baseHash: 'périmé' } }, reply);
  assert.deepEqual(await put(), { status: 409, error: 'CONFLICT', message: 'CONFLICT' });
  assert.deepEqual(opened.at(-1), { caller: { role: 'operator' }, ref: 's', opts: { write: true } });
  open = async () => { throw fail('READ_ONLY'); };
  assert.deepEqual(await put(), { status: 403, error: 'READ_ONLY', message: 'READ_ONLY' });
  open = async () => { throw Object.assign(new Error('password=hunter2'), { code: 'weird: hunter2' }); };
  assert.deepEqual(await put(), { status: 502, error: 'FAILED', message: 'FAILED' });
});

test('manifeste : singleton, outil déclaré destructif', () => {
  const m = JSON.parse(readFileSync(new URL('../module.json', import.meta.url), 'utf8'));
  assert.equal(m.singleton, true);
  assert.ok(m.mcp.tools.every((t) => t.destructive === true));
});
