// Superviseur Docker : exécuté comme un simple processus, avec une fausse image et de faux builds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../../scripts/docker-supervisor.mjs', import.meta.url));
const waitFor = async (fn, ms = 15_000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); } throw new Error('timeout'); };
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });

/** Faux serveur : répond son nom ; `/switch` active un lot puis quitte (0) ; `/crash` quitte (7). */
const server = (name, healthy = true) => `
const http = require('http'); const fs = require('fs');
http.createServer((q, s) => {
  if (q.url === '/switch') { fs.writeFileSync(process.env.PENDING, fs.readFileSync(process.env.NEXT)); fs.writeFileSync(process.env.ACTIVE, JSON.stringify({ build: '2', imageId: 'img1' })); s.end(); setTimeout(() => process.exit(0), 50); return; }
  if (q.url === '/crash') { s.end(); setTimeout(() => process.exit(7), 50); return; }
  if (q.url === '/api/health') { s.writeHead(${healthy ? 200 : 503}); s.end(JSON.stringify({ status: '${healthy ? 'ok' : 'ko'}' })); return; }
  s.end(JSON.stringify({ name: '${name}', sup: process.env.OLOGICOS_SUPERVISED }));
}).listen(Number(process.env.PORT), '127.0.0.1');`;

async function env(t, { newHealthy = true, active = null } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'sup-')); const image = path.join(dir, 'app'); const base = path.join(dir, 'srv');
  const put = (root, code) => { mkdirSync(path.join(root, 'core/backend/src'), { recursive: true }); writeFileSync(path.join(root, 'core/backend/src/server.js'), code); };
  put(image, server('image')); writeFileSync(path.join(image, '.image-id'), 'img1\n');
  put(path.join(base, 'builds/1'), server('b1')); put(path.join(base, 'builds/2'), server('b2', newHealthy)); mkdirSync(path.join(base, 'state'));
  if (active) writeFileSync(path.join(base, 'active.json'), JSON.stringify(active));
  const port = await freePort(); const next = path.join(dir, 'next.json');
  writeFileSync(next, JSON.stringify({ kind: 'modules', build: '2', previousBuild: active?.build ?? null, imageId: 'img1', historyId: 'h1', healthUrl: `http://127.0.0.1:${port}/api/health`, timeoutMs: 1500 }));
  const p = spawn(process.execPath, [SCRIPT], { stdio: 'ignore', env: { PATH: process.env.PATH, PORT: String(port), OLOGICOS_IMAGE_ROOT: image, OLOGICOS_BUILDS_DIR: base, OLOGICOS_SUPERVISOR_POLL_MS: '100', PENDING: path.join(base, 'state/pending.json'), ACTIVE: path.join(base, 'active.json'), NEXT: next } });
  const exited = new Promise((r) => p.once('exit', (code) => r(code)));
  t.after(() => p.kill('SIGKILL'));
  const get = (u = '/') => fetch(`http://127.0.0.1:${port}${u}`).then((r) => r.text()).catch(() => '');
  const name = async () => { try { return JSON.parse(await get()).name; } catch { return null; } };
  return { base, p, exited, get, name, result: () => { try { return JSON.parse(readFileSync(path.join(base, 'state/result.json'), 'utf8')); } catch { return null; } } };
}

test('superviseur : image, lot sain → nouveau build ; arrêt propre sur SIGTERM', async (t) => {
  const e = await env(t);
  assert.equal(await waitFor(e.name), 'image');
  await e.get('/switch');
  await waitFor(async () => (await e.name()) === 'b2');
  assert.equal((await waitFor(e.result)).status, 'ok');
  e.p.kill('SIGTERM');
  assert.equal(await e.exited, 143);
});

test('superviseur : lot défaillant → retour au build précédent, build fautif supprimé', async (t) => {
  const e = await env(t, { newHealthy: false, active: { build: '1', imageId: 'img1' } });
  await waitFor(async () => (await e.name()) === 'b1');
  await e.get('/switch');
  assert.equal((await waitFor(e.result)).status, 'rolled_back');
  await waitFor(async () => (await e.name()) === 'b1');
  assert.ok(!existsSync(path.join(e.base, 'builds/2')));
});

test('superviseur : image différente → builds ignorés et supprimés ; un plantage garde son code de sortie', async (t) => {
  const e = await env(t, { active: { build: '1', imageId: 'ancienne' } });
  assert.equal(await waitFor(e.name), 'image');
  assert.ok(!existsSync(path.join(e.base, 'builds/1')));
  await e.get('/crash');
  assert.equal(await e.exited, 7);
});
