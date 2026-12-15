import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, checkConfig } from './env.js';

test('checkConfig : signale toutes les valeurs d\'exemple d\'un coup, accepte une config valide', () => {
  const bad = checkConfig(loadConfig({ JWT_SECRET: 'change-me', MASTER_ENCRYPTION_KEY: 'change-me-64-hex-chars', MCP_API_KEY: 'change-me', ADMIN_EMAIL: 'a@b.io', ADMIN_PASSWORD: 'change-me' }));
  assert.equal(bad.errors.length, 2);
  assert.match(bad.errors.join('\n'), /JWT_SECRET/);
  assert.match(bad.errors.join('\n'), /MASTER_ENCRYPTION_KEY/);
  assert.equal(bad.warnings.length, 1); // MCP désactivée : pas bloquant (le premier admin est créé par l'assistant de premier démarrage)
  const ok = checkConfig(loadConfig({ JWT_SECRET: 'j'.repeat(40), MASTER_ENCRYPTION_KEY: 'ab'.repeat(32), ADMIN_EMAIL: 'a@b.io', ADMIN_PASSWORD: 'long-enough-1' }));
  assert.deepEqual(ok, { errors: [], warnings: [] });
  assert.equal(checkConfig(loadConfig({ JWT_SECRET: 'j'.repeat(40), MASTER_ENCRYPTION_KEY: 'zz'.repeat(32) })).errors.length, 1); // non hexadécimale
});
