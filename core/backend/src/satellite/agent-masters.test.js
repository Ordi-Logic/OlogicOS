// Agent satellite à plusieurs maîtres : rotation, liste conservée, repli d'enrôlement limité à l'adresse d'origine, maître du même processus ; exemplaires de modules séparés.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { scopedUrl } from '../module-loader/scope.js';
import { cleanMasters, createSatelliteAgent } from './agent.js';

const fp = (c) => `sha256:${c.repeat(64)}`; const A = { url: 'https://a:3001', fingerprint: fp('a') }; const B = { url: 'https://b:3001', fingerprint: fp('b') };
const until = async (fn) => { const t = Date.now(); while (Date.now() - t < 5000) { if (fn()) return; await new Promise((r) => setTimeout(r, 5)); } throw new Error('délai dépassé'); };
/** Réseau simulé : `up` = maître joignable ; `auth` décide de l'acceptation du jeton. */
function setup(t, { state = null, enrollToken = '' } = {}) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'agent-')); t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const file = path.join(dataDir, 'secrets', 'satellite.json');
  if (state) { mkdirSync(path.dirname(file)); writeFileSync(file, JSON.stringify(state)); }
  const w = { up: A.url, tries: [], socks: [], auth: () => true, masters: [A, B], read: () => JSON.parse(readFileSync(file, 'utf8')) };
  const ioClient = (url, o) => {
    const s = new EventEmitter(); const base = url.replace('/satellite', ''); w.tries.push({ url: base, auth: o.auth, pinned: !!o.agent }); w.socks.push(s);
    const emit = s.emit.bind(s); s.sent = []; s.emit = (...a) => { s.sent.push(a); }; s.server = emit;
    s.disconnect = () => { s.connected = false; };
    setImmediate(() => { if (w.up !== base) return emit('connect_error', new Error('xhr')); if (!w.auth(o.auth, base)) return emit('connect_error', new Error('unauthorized')); s.connected = true; if (o.auth.enrollToken) emit('enrolled', { token: 'sess' }); emit('hello', { masters: w.masters }); });
    return s;
  };
  w.agent = createSatelliteAgent({ masterUrl: A.url, masterFingerprint: A.fingerprint, enrollToken, dataDir, log: {}, ioClient, retry: { nextMs: 5, minMs: 5, maxMs: 10, multiMaxMs: 10 } });
  t.after(() => w.agent.stop());
  w.cut = () => { const s = w.socks.at(-1); s.connected = false; s.server('disconnect'); };
  return w;
}

test('liste de maîtres : seules les adresses https avec empreinte valide sont gardées', () => {
  assert.deepEqual(cleanMasters([A, { url: 'http://x', fingerprint: fp('c') }, { url: 'https://x' }, null, { url: 'https://y', fingerprint: 'sha256:zz' }]), [A]);
  assert.equal(cleanMasters(Array.from({ length: 30 }, () => A)).length, 10); assert.deepEqual(cleanMasters('x'), []);
});

test('maître perdu : passe au suivant avec son empreinte, s\'en souvient au redémarrage et revient à l\'origine si besoin', async (t) => {
  const w = setup(t, { enrollToken: 'enr' }); w.agent.start(); await until(() => w.agent.status.connected);
  assert.deepEqual([w.read().token, w.read().masters.length], ['sess', 2]);
  w.up = B.url; w.cut(); await until(() => w.agent.status.connected && w.agent.status.master === B.url);
  assert.deepEqual(w.tries.at(-1), { url: B.url, auth: { token: 'sess' }, pinned: true }); assert.equal(w.read().last.url, B.url);
  const w2 = setup(t, { state: w.read() }); w2.up = B.url; w2.agent.start(); await until(() => w2.agent.status.connected); assert.equal(w2.tries[0].url, B.url, 'dernier maître valide d\'abord');
  w2.up = A.url; w2.cut(); await until(() => w2.agent.status.connected); assert.equal(w2.agent.status.master, A.url);
  // Ancien format d'état (sans liste) relu tel quel.
  const w3 = setup(t, { state: { masterUrl: A.url, token: 'vieux' } }); w3.agent.start(); await until(() => w3.agent.status.connected); assert.deepEqual(w3.tries[0].auth, { token: 'vieux' });
});

test('jeton d\'enrôlement : jamais présenté à un autre maître que celui choisi par l\'administrateur', async (t) => {
  const w = setup(t, { state: { masterUrl: A.url, token: 'perime', masters: [A, B], last: B }, enrollToken: 'enr' });
  w.up = B.url; w.auth = () => false; w.agent.start(); await until(() => w.tries.length > 6);
  assert.ok(w.tries.every((x) => x.url === A.url || !x.auth.enrollToken));
  w.up = A.url; w.auth = (a) => a.enrollToken === 'enr'; await until(() => w.agent.status.connected); assert.equal(w.read().token, 'sess');
});

test('maître du même processus : l\'agent s\'y connecte aussitôt, puis reprend la liste ; l\'adresse locale n\'est pas mémorisée', async (t) => {
  const w = setup(t, { state: { masterUrl: A.url, token: 'sess', masters: [A, B] } }); w.agent.start(); await until(() => w.agent.status.connected);
  const local = { url: 'https://127.0.0.1:3001', fingerprint: fp('c') }; w.up = local.url; w.agent.setLocal(local);
  await until(() => w.agent.status.connected && w.agent.status.master === local.url); assert.notEqual(w.read().last?.url, local.url);
  w.up = A.url; w.agent.setLocal(null); await until(() => w.agent.status.connected && w.agent.status.master === A.url);
});

test('domaines : le même module chargé deux fois garde un état distinct, y compris dans ses fichiers importés', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'scope-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, 'state.mjs'), 'export const s = { ctx: null };'); writeFileSync(path.join(dir, 'index.mjs'), "import { s } from './state.mjs'; import path from 'node:path'; export const bind = (c) => { s.ctx = c; }; export const get = () => s.ctx; export const lazy = async () => (await import('./state.mjs')).s.ctx; export { path };");
  const href = pathToFileURL(path.join(dir, 'index.mjs')).href;
  const [a, b, c] = [await import(scopedUrl(href, 'satellite')), await import(scopedUrl(href, 'm1')), await import(scopedUrl(href, null))];
  a.bind('agent'); b.bind('serveur'); assert.deepEqual([a.get(), b.get(), c.get(), await a.lazy(), await b.lazy()], ['agent', 'serveur', null, 'agent', 'serveur']);
  assert.equal(a.path, b.path);
});
