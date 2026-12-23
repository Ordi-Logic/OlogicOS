// Bout en bout réel de la section `database_query_report` : serveur complet, vrais modules, vrai MongoDB.
// Ignoré sans TEST_MONGO_URI. Ne crée et ne supprime QUE la base `ologicos_test_<aléa>` (système ET données de test).
// REPORT_OUT=<dossier> conserve les exports PDF / HTML / CSV produits, pour inspection visuelle.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MongoClient } from 'mongodb';
import { buildServer } from '../../../core/backend/src/server.js';
import { loadConfig } from '../../../core/backend/src/config/env.js';
import { overridePublicKeyForTests } from '../../../core/backend/src/licensing/publicKey.js';
import { KEY_PREFIX, b64urlEncode, signingInput } from '../../../core/backend/src/licensing/format.js';

const URI = process.env.TEST_MONGO_URI;
const opts = { skip: URI ? false : 'TEST_MONGO_URI non défini' };
const DB = `ologicos_test_${randomBytes(5).toString('hex')}`;
const ADMIN = { email: 'admin@real.io', password: 'correct-horse-battery' };
let raw; let app; let token; let id; let source;
const call = (method, url, payload) => app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });
const U = (p) => `/api/modules/report-builder/instances/${id}${p}`;

const REGIONS = [['Estrie', 10], ['Montérégie', 1000], ['Outaouais', 100]];
const SELLERS = [['Alice', 1], ['Bruno', 3]];
const PER_SELLER = 40;

before(async () => {
  if (!URI) return;
  raw = await new MongoClient(URI, { serverSelectionTimeoutMS: 5000 }).connect();
  const docs = [];
  for (const [region, base] of REGIONS) for (const [vendeur, k] of SELLERS) for (let i = 0; i < PER_SELLER; i++) {
    docs.push({ client: { nom: `Client ${region} ${vendeur} ${i}` }, region, vendeur, ca: base * k, date: new Date(Date.now() - i * 3_600_000) });
  }
  docs.push({ client: { nom: 'Hors période' }, region: 'Estrie', vendeur: 'Alice', ca: 999_999, date: new Date(Date.now() - 400 * 86_400_000) });
  await raw.db(DB).collection('ventes').insertMany(docs);

  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  overridePublicKeyForTests(publicKey.export({ type: 'spki', format: 'pem' }));
  const body = b64urlEncode(JSON.stringify({ licenseId: randomUUID(), licensedTo: 'T', tier: 'pro', maxInstances: 25, features: ['report-builder'],
    issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), supportUntil: null }));
  const config = loadConfig({ MONGO_URI: URI, MONGO_DB: DB, JWT_SECRET: 'j'.repeat(40), MASTER_ENCRYPTION_KEY: 'ab'.repeat(32), LOG_LEVEL: 'silent', ADMIN_EMAIL: ADMIN.email, ADMIN_PASSWORD: ADMIN.password, SCHEDULER_ENABLED: 'false' });
  app = await buildServer({ withDb: true, config });
  token = (await app.inject({ method: 'POST', url: '/api/auth/login', payload: ADMIN })).json().accessToken;
  const lic = await call('POST', '/api/system/license/activate', { key: `${KEY_PREFIX}.${body}.${b64urlEncode(sign(null, signingInput(body), privateKey))}` });
  assert.equal(lic.statusCode, 200, lic.body);
  const insts = (await call('GET', '/api/instances?moduleId=report-builder')).json();
  id = (Array.isArray(insts) ? insts : insts.items).find((i) => i.moduleId === 'report-builder').id;
  const created = await call('POST', '/api/instances', { moduleId: 'mongodb-manager', name: 'Commerce', config: { instanceName: 'Commerce', connectionUri: URI } });
  assert.equal(created.statusCode, 201, created.body);
  source = { moduleId: 'mongodb-manager', instanceId: created.json().id, database: DB };
});
after(async () => {
  if (!URI) return;
  assert.match(DB, /^ologicos_test_[0-9a-f]{10}$/);
  await app?.close();
  await raw.db(DB).dropDatabase();
  await raw.close();
});

const section = () => ({
  source, query: { mode: 'find', collection: 'ventes', periodField: 'date' },
  columns: [{ field: 'client.nom', label: 'Client', width: 3 }, { field: 'date', label: 'Date', format: 'date' }, { field: 'ca', label: 'Montant', format: 'currency', width: 2 }],
  groupBy: [{ field: 'region', label: 'Région', sortByAggregation: { index: 0, direction: 'desc' } }, { field: 'vendeur', label: 'Vendeur', sortByAggregation: { index: 0, direction: 'desc' } }],
  aggregations: [{ field: 'ca', operation: 'sum', label: 'CA' }],
  sortBy: [{ field: 'client.nom', direction: 'asc' }], maxRows: 5000,
});

test('introspection → aperçu 25 lignes → modèle → génération → PDF / HTML / CSV', opts, async () => {
  const schema = (q) => call('GET', U(`/db-sources/mongodb-manager/${source.instanceId}/schema?${new URLSearchParams(q)}`));
  const objects = await schema({ database: DB });
  assert.equal(objects.statusCode, 200, objects.body);
  assert.ok(objects.json().objects.some((o) => o.name === 'ventes'));
  const fields = (await schema({ database: DB, name: 'ventes' })).json().fields.map((f) => f.name);
  for (const f of ['client.nom', 'region', 'vendeur', 'ca', 'date']) assert.ok(fields.includes(f), f);

  const preview = await call('POST', U('/db-sources/preview'), { config: section(), lang: 'fr' });
  assert.equal(preview.statusCode, 200, preview.body);
  assert.equal(preview.json().blocks[0].rows.filter((r) => r.t === 'row').length, 25);

  const tpl = await call('POST', U('/templates'), {
    name: { fr: 'Ventes par région', en: 'Sales by region' }, category: 'executive',
    sections: [{ id: 's1', type: 'database_query_report', config: section() }],
  });
  assert.equal(tpl.statusCode, 201, tpl.body);
  const gen = await call('POST', U(`/templates/${tpl.json().id}/generate`), { periodDays: 30, lang: 'fr' });
  assert.equal(gen.statusCode, 200, gen.body);
  assert.equal(gen.json().status, 'ok', gen.body);
  const aid = gen.json().id;

  const doc = (await call('GET', U(`/archives/${aid}/document?lang=fr`))).json();
  const block = doc.blocks[0];
  assert.equal(block.kind, 'data-table');
  assert.equal(block.rows.filter((r) => r.t === 'row').length, 240, 'la ligne hors période est exclue');
  const groups = (level) => block.rows.filter((r) => r.t === 'group' && r.level === level).map((r) => r.text);
  assert.deepEqual(groups(0).map((t) => REGIONS.find(([n]) => t.includes(n))[0]), ['Montérégie', 'Outaouais', 'Estrie']);
  assert.match(groups(1)[0], /Bruno/);
  assert.match(groups(1)[1], /Alice/);
  const total = block.rows.at(-1);
  assert.equal(total.t, 'total');
  assert.match(total.cells.join('').replace(/\s/g, ''), /177600/); // (10+1000+100) × (1+3) × 40

  const out = {};
  for (const f of ['pdf', 'html', 'csv']) {
    const r = await call('GET', U(`/archives/${aid}/export/${f}?lang=fr`));
    assert.equal(r.statusCode, 200, f);
    out[f] = r.rawPayload;
    if (process.env.REPORT_OUT) writeFileSync(join(process.env.REPORT_OUT, `ventes.${f}`), r.rawPayload);
  }
  assert.equal(out.pdf.subarray(0, 5).toString(), '%PDF-');
  assert.match(out.html.toString(), /Montérégie/);
  assert.deepEqual([...out.csv.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.equal(out.csv.toString().trimEnd().split('\r\n').filter((l) => l.includes('Client ')).length, 240);
});

test('$out et $merge refusés : aucune collection créée', opts, async () => {
  for (const stage of [{ $out: 'vol' }, { $merge: { into: 'vol' } }, { $facet: { a: [{ $out: 'vol' }] } }]) {
    const r = await call('POST', U('/db-sources/preview'), { config: { source, query: { mode: 'aggregate', collection: 'ventes', aggregationPipeline: JSON.stringify([stage]) }, columns: [{ field: 'region' }] } });
    assert.ok(r.statusCode >= 400 && r.statusCode < 500, `${JSON.stringify(stage)} → ${r.statusCode}`);
  }
  assert.deepEqual(await raw.db(DB).listCollections({ name: 'vol' }).toArray(), []);
  const ok = await call('POST', U('/db-sources/preview'), { detect: true, config: { source, query: { mode: 'aggregate', collection: 'ventes', aggregationPipeline: JSON.stringify([{ $group: { _id: '$region', ca: { $sum: '$ca' } } }]) } } });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.ok(ok.json().fields.includes('ca'));
});
