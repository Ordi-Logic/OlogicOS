import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { BACKUP_COLLECTIONS } from './backup.js';

test('sauvegarde avant mise à jour : chaque collection visée est réellement utilisée par le cœur', () => {
  const sources = ['../repos', '../integrations', '../config'].flatMap((d) => readdirSync(new URL(d, import.meta.url))
    .filter((f) => f.endsWith('.js') && !f.endsWith('.test.js'))
    .map((f) => readFileSync(new URL(`${d}/${f}`, import.meta.url), 'utf8'))).join('\n');
  for (const name of BACKUP_COLLECTIONS) assert.match(sources, new RegExp(`\\b${name}\\b`), name);
  assert.ok(BACKUP_COLLECTIONS.includes('user_desktops'));
});
