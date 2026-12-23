// Le réglage « rétention des métriques » gouverne les collections `samples` : ni le manifeste ni le module ne figent 7 jours.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { applyRetention } from './retention.js';
import { listModuleDirs, needs } from '../test-module-paths.js';

const dirs = Object.fromEntries(listModuleDirs().map(({ id, dir }) => [id, dir]));
const ids = Object.keys(dirs);
const manifests = ids.map((id) => JSON.parse(readFileSync(`${dirs[id]}/module.json`, 'utf8')));

test('aucun manifeste ne fixe ttlDays sur samples', () => {
  const pinned = manifests.filter((m) => (m.collections ?? []).some((c) => c.name === 'samples' && c.ttlDays !== undefined)).map((m) => m.id);
  assert.deepEqual(pinned, []);
});

test('aucun module ne purge samples avec une durée en dur', () => {
  const offenders = ids.filter((id) => {
    const f = `${dirs[id]}/backend/state.js`;
    return existsSync(f) && /samples['\)]*\?\.deleteMany\(\{ ts: \{ \$lt/.test(readFileSync(f, 'utf8'));
  });
  assert.deepEqual(offenders, []);
});

test('le réglage est appliqué à l\'index TTL', needs('opnsense'), async () => {
  const seen = {};
  const db = { collection: (name) => ({ collectionName: name, createIndex: async (_k, o) => { if (o.expireAfterSeconds) seen[name] = o.expireAfterSeconds; } }) };
  const registry = new Map(manifests.filter((m) => m.id === 'opnsense').map((m) => [m.id, { status: 'loaded', manifest: m }]));
  await applyRetention({ db, registry, settings: { general: { eventsRetentionDays: 30, metricsRetentionDays: 21 }, security: { auditRetentionDays: 90 } } });
  assert.equal(seen.mod_opnsense_samples, 21 * 86400);
});
