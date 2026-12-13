import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, cp, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scaffold } from '../../../scripts/new-module.js';
import { buildServer } from './server.js';
import { loadConfig } from './config/env.js';
import { createCrypto } from './crypto/index.js';
import { hashPassword } from './auth/password.js';
import { memoryRepos } from './test-helpers.js';

const realTemplate = fileURLToPath(new URL('../../../modules/_template', import.meta.url));
const dirs = [];
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));
async function sandbox() {
  const d = await mkdtemp(path.join(tmpdir(), 'ologicos-new-'));
  dirs.push(d);
  await cp(realTemplate, path.join(d, '_template'), { recursive: true });
  return d;
}

test('new-module : le module généré est valide et se charge sans modification', async () => {
  const modulesDir = await sandbox();
  const r = await scaffold({ id: 'my-switch', label: 'Mon switch', modulesDir });
  assert.equal(r.tool, 'my_switch_get_status');

  const m = JSON.parse(await readFile(path.join(modulesDir, 'my-switch', 'module.json'), 'utf8'));
  assert.equal(m.id, 'my-switch');
  assert.deepEqual(m.events, ['my-switch.collected']);
  assert.equal(m.mcp.tools[0].name, 'my_switch_get_status');
  assert.ok(!JSON.stringify(m).includes('template'));
  for (const f of ['fr', 'en']) assert.equal(JSON.parse(await readFile(path.join(modulesDir, 'my-switch', 'locales', `${f}.json`), 'utf8')).widget.title, 'Mon switch');
  assert.match(await readFile(path.join(modulesDir, 'my-switch', 'ui', 'Widget.tsx'), 'utf8'), /mod:my-switch/);
  assert.match(await readFile(path.join(modulesDir, 'my-switch', 'backend', 'jobs.js'), 'utf8'), /'my-switch\.collected'/);

  // Chargement réel par le cœur : manifeste valide, handlers présents.
  const repos = memoryRepos();
  await repos.users.create({ email: 'a@b.io', passwordHash: await hashPassword('correct-horse'), role: 'admin' });
  const app = await buildServer({ withDb: false, repos, config: loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MODULES_DIR: modulesDir, SCHEDULER_ENABLED: 'false' }), crypto: createCrypto({ masterKey: 'e'.repeat(64) }) });
  try {
    const e = app.modules.registry.get('my-switch');
    assert.equal(e.status, 'loaded', e.error);
    assert.equal(app.modules.registry.get('template'), undefined);
  } finally { await app.close(); }
});

test('new-module : refuse les ids invalides, réservés ou déjà pris, sans rien écrire', async () => {
  const modulesDir = await sandbox();
  for (const id of ['', 'A', 'x', '1abc', 'a_b', '../evil', 'a/b', '-ab', 'ab ', 'x'.repeat(33)]) await assert.rejects(scaffold({ id, modulesDir }), /invalide/, JSON.stringify(id));
  for (const id of ['core', 'mcp', 'api', 'ologicos', 'system']) await assert.rejects(scaffold({ id, modulesDir }), /réservé/);
  await scaffold({ id: 'ok-mod', modulesDir });
  await assert.rejects(scaffold({ id: 'ok-mod', modulesDir }), /existe déjà/);
  assert.deepEqual((await readdir(modulesDir)).sort(), ['_template', 'ok-mod']);
});
