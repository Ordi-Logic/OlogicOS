// File d'écritures disque du satellite : mise de côté en cas de coupure, rejeu ordonné, bornes, refus définitif.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSpool } from '../satellite/spool.js';
import { createRemoteDb } from '../satellite/remote-db.js';
import { enc } from './wire.js';

const tmp = () => { const d = mkdtempSync(path.join(os.tmpdir(), 'spool-')); return { d, file: path.join(d, 'spool', 'db.jsonl') }; };
const quiet = { warn() {} };

test('insertions mises de côté quand le lien est coupé, autres opérations non', async () => {
  const { d, file } = tmp(); try {
    const spool = createSpool({ file, log: quiet });
    let up = false; const sent = [];
    const call = async (_e, msg) => { if (!up) throw new Error('SATELLITE_LINK_DOWN'); sent.push(msg); return { ok: true, value: enc({ n: 1 }) }; };
    const col = createRemoteDb({ call, spool }).collection('mod_x_samples');
    assert.deepEqual(await col.insertOne({ instanceId: 'a', v: 1 }), { acknowledged: true, queued: true });
    await col.insertMany([{ instanceId: 'a', v: 2 }]);
    await assert.rejects(col.findOne({ instanceId: 'a' }), /LINK_DOWN/); // une lecture ne se met pas en file
    await assert.rejects(col.deleteMany({ instanceId: 'a' }), /LINK_DOWN/);
    assert.equal(spool.size(), 2);
    assert.equal(statSync(file).mode & 0o777, 0o600);

    up = true;
    assert.equal(await spool.drain(async (e) => { try { await call('db', e); return 'ok'; } catch { return 'retry'; } }), 2);
    assert.deepEqual(sent.map((m) => m.op), ['insertOne', 'insertMany']); // ordre conservé
    assert.equal(spool.size(), 0); assert.equal(existsSync(file), false);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('rejeu : « retry » conserve le reste, « drop » abandonne l\'entrée refusée, entrées périmées ignorées', async () => {
  const { d, file } = tmp(); try {
    let now = 1_000_000;
    const spool = createSpool({ file, clock: () => now, maxAgeMs: 10_000, log: quiet });
    for (const k of ['old']) spool.append({ k });
    now += 20_000; // « old » est maintenant périmée
    for (const k of ['a', 'b', 'c', 'd']) spool.append({ k });
    const seen = [];
    const n = await spool.drain(async (e) => { seen.push(e.k); return e.k === 'a' ? 'drop' : e.k === 'c' ? 'retry' : 'ok'; });
    assert.deepEqual(seen, ['a', 'b', 'c']); assert.equal(n, 1);
    assert.equal(spool.size(), 2); // c (à rejouer) et d (pas encore tentée)
    seen.length = 0;
    await spool.drain(async (e) => { seen.push(e.k); return 'ok'; });
    assert.deepEqual(seen, ['c', 'd']);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('file bornée : les écritures au-delà de la taille maximale sont abandonnées', () => {
  const { d, file } = tmp(); try {
    const spool = createSpool({ file, maxBytes: 300, log: quiet });
    const results = Array.from({ length: 10 }, (_, i) => spool.append({ collection: 'c', op: 'insertOne', args: 'x'.repeat(40), i }));
    assert.ok(results.includes(true) && results.includes(false));
    assert.ok(statSync(file).size <= 300);
  } finally { rmSync(d, { recursive: true, force: true }); }
});
