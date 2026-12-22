import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, cp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { scaffold } from '../../../../scripts/new-module.js';
import { buildServer } from '../server.js';
import { loadConfig } from '../config/env.js';
import { resolveModuleRoots, findModuleDir } from '../config/module-roots.js';
import { createCrypto } from '../crypto/index.js';
import { memoryRepos } from '../test-helpers.js';
import { moduleDir } from '../test-module-paths.js';

const tmp = [];
after(() => Promise.all(tmp.map((d) => rm(d, { recursive: true, force: true }))));
async function repoLike() {
  const d = await mkdtemp(path.join(tmpdir(), 'ologicos-roots-'));
  tmp.push(d);
  await cp(moduleDir('_template'), path.join(d, 'modules', '_template'), { recursive: true });
  return d;
}

test('resolveModuleRoots : MODULES_DIRS > MODULES_DIR > racines existantes du dépôt', async () => {
  const base = await repoLike();
  await cp(path.join(base, 'modules'), path.join(base, 'modules-pro'), { recursive: true });
  assert.deepEqual(resolveModuleRoots({}, base), [path.join(base, 'modules'), path.join(base, 'modules-pro')]); // les absentes sont ignorées
  assert.deepEqual(resolveModuleRoots({ MODULES_DIR: '/x/y' }, base), ['/x/y']);
  assert.deepEqual(resolveModuleRoots({ MODULES_DIR: '/x/y', MODULES_DIRS: ['/a', '/b'].join(path.delimiter) }, base), ['/a', '/b']);
});

test('chargeur : modules découverts dans toutes les racines, doublon d\'id ignoré, racine absente tolérée', async () => {
  const base = await repoLike();
  const core = path.join(base, 'modules'); const pro = path.join(base, 'modules-pro');
  await cp(path.join(core, '_template'), path.join(pro, '_template'), { recursive: true });
  await scaffold({ id: 'mod-core', modulesDir: core });
  await scaffold({ id: 'mod-pro', modulesDir: core, edition: 'pro' });
  assert.ok(existsSync(path.join(pro, 'mod-pro', 'module.json')), 'édition pro → modules-pro');
  await assert.rejects(() => scaffold({ id: 'mod-pro', modulesDir: core, edition: 'homelab' }), /existe déjà/); // id déjà pris dans une autre racine
  const ent = path.join(base, 'modules-enterprise');
  await cp(path.join(pro, 'mod-pro'), path.join(ent, 'mod-pro'), { recursive: true }); // vrai doublon dans une racine suivante
  await assert.rejects(() => scaffold({ id: 'x', modulesDir: core, edition: 'nope' }), /Édition inconnue/);

  const repos = memoryRepos();
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', SCHEDULER_ENABLED: 'false', MODULES_DIRS: [core, pro, ent, path.join(base, 'absent')].join(path.delimiter) });
  const app = await buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }) });
  try {
    const reg = app.modules.registry;
    assert.equal(reg.get('mod-core').status, 'loaded');
    assert.equal(reg.get('mod-pro').status, 'loaded');
    assert.equal(reg.get('mod-pro').root, 'modules-pro'); // la première racine gagne
    assert.equal(reg.get('mod-pro').dir, path.join(pro, 'mod-pro'));
    assert.equal(reg.get('mod-core').root, 'modules');
    assert.equal(findModuleDir([core, pro], 'mod-pro'), path.join(pro, 'mod-pro'));
    assert.equal(findModuleDir([core, pro], 'nope'), null);
  } finally { await app.close(); }
});
