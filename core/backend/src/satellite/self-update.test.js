// Mise à jour d'un satellite : garde-fous locaux et chien de garde sans port HTTP (santé = reconnexion au maître, en version attendue).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, statSync } from 'node:fs';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSelfUpdater, healthFile } from './self-update.js';

const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'selfupd-'));
const WATCHDOG = fileURLToPath(new URL('../../scripts/updater-watchdog.mjs', import.meta.url));

test('apply : tag invalide et mise à jour désactivée refusés avant tout accès réseau', async (t) => {
  const dataDir = tmp(); t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const u = createSelfUpdater({ dataDir, env: {}, log: {}, version: '1.0.0' }); t.after(() => u.stop());
  for (const bad of ['', 'latest', 'v1.0.0; rm -rf /', '../v2.0.0', 42, null]) await assert.rejects(u.apply(bad), (e) => e.code === 'TAG_INVALID');
  const off = createSelfUpdater({ dataDir, env: { OLOGICOS_SATELLITE_SELF_UPDATE: 'false' }, log: {}, version: '1.0.0' });
  await assert.rejects(off.apply('v2.0.0'), (e) => e.code === 'DISABLED');
});

test('santé : fichier écrit en 0600 avec connexion et version, lu par le chien de garde', async (t) => {
  const dataDir = tmp(); t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  let connected = false;
  const u = createSelfUpdater({ dataDir, env: {}, log: {}, version: '1.2.3' }); t.after(() => u.stop());
  u.startHealth(() => connected);
  assert.equal(statSync(healthFile(dataDir)).mode & 0o777, 0o600);
  assert.deepEqual(['connected', 'version'].map((k) => JSON.parse(readFileSync(healthFile(dataDir), 'utf8'))[k]), [false, '1.2.3']);
});

function runWatchdog({ root, previous, state, health, expect, timeoutMs }) {
  mkdirSync(state, { recursive: true });
  const pending = path.join(state, 'pending.json');
  writeFileSync(pending, JSON.stringify({ historyId: 'h', rootDir: root, previousDir: previous, healthFile: health, expectVersion: expect, startDelayMs: 0, timeoutMs, restart: { mode: 'exit' } }));
  return new Promise((resolve) => { spawn(process.execPath, [WATCHDOG, pending], { stdio: 'ignore' }).on('exit', () => resolve(JSON.parse(readFileSync(path.join(state, 'result.json'), 'utf8')))); });
}

test('chien de garde : sain si connecté en version attendue, sinon retour arrière', async (t) => {
  const base = tmp(); t.after(() => rmSync(base, { recursive: true, force: true }));
  const mk = (n) => { const root = path.join(base, n, 'app'); const previous = path.join(base, n, 'app.previous'); mkdirSync(root, { recursive: true }); mkdirSync(previous, { recursive: true }); writeFileSync(path.join(previous, 'old'), 'x'); writeFileSync(path.join(root, 'new'), 'x'); return { root, previous, state: path.join(base, n, 'state'), health: path.join(base, n, 'health.json') }; };
  const fresh = (o) => JSON.stringify({ connected: true, version: '2.0.0', at: new Date().toISOString(), ...o });

  const good = mk('good'); writeFileSync(good.health, fresh({}));
  assert.equal((await runWatchdog({ ...good, expect: '2.0.0', timeoutMs: 3000 })).status, 'ok');

  for (const [name, content] of [['mauvaise-version', fresh({ version: '1.0.0' })], ['deconnecte', fresh({ connected: false })], ['perime', fresh({ at: new Date(Date.now() - 60_000).toISOString() })]]) {
    const c = mk(name); writeFileSync(c.health, content);
    const r = await runWatchdog({ ...c, expect: '2.0.0', timeoutMs: 600 });
    assert.equal(r.status, 'rolled_back', name);
    assert.ok(existsSync(path.join(c.root, 'old')) && !existsSync(path.join(c.root, 'new')), `${name} : version précédente restaurée`);
  }
});
