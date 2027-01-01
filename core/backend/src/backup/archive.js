// Contenu d'une archive (avant chiffrement) : gzip de lignes, 'M' + JSON (description) ou 'D' + EJSON canonique (document).
// Ordre : manifest, keys, file*, (collection, D*)*, end. La ligne « end » porte les comptes : son absence signale une archive incomplète.
import { pipeline } from 'node:stream/promises';
import { createGzip, createGunzip } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { EJSON } from 'bson';
import { BackupError, encryptWith, decryptWith } from './cipher.js';

export const FORMAT = 1;
/** Sessions, défis et bail : propres à l'installation d'origine, jamais sauvegardés. */
export const EPHEMERAL = new Set(['refresh_tokens', 'auth_2fa_challenges', 'password_resets', 'session_locks', 'system_master_lease', 'idp_grants', 'system_extension_devices', 'system_extension_pairings']);
/** Fichiers de `data/` repris tels quels (liste blanche, aussi appliquée à la restauration). `runtime.json` est propre à la machine. */
export const DATA_FILES = ['modules-lock.json', 'secrets/satellite-tls.crt', 'secrets/satellite-tls.key'];
const NAME = /^[A-Za-z0-9_.-]{1,120}$/;
export const isBackedUp = (name) => NAME.test(name) && !name.startsWith('system.') && !EPHEMERAL.has(name);

const meta = (o) => `M${EJSON.stringify(o)}\n`;

async function* lines({ db, dataDir, keys, appVersion, modules, now, exclude }) {
  yield meta({ t: 'manifest', format: FORMAT, appVersion, createdAt: now.toISOString(), modules });
  yield meta({ t: 'keys', masterKey: keys.masterKey, masterKeyId: keys.masterKeyId ?? 'k1', oldKeys: keys.oldKeys ?? '' });
  for (const name of DATA_FILES) {
    let content;
    try { content = await readFile(path.join(dataDir, name)); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
    yield meta({ t: 'file', name, data: content.toString('base64') });
  }
  const counts = {};
  const all = await db.listCollections({}, { nameOnly: false }).toArray();
  for (const { name, type, options } of all.sort((a, b) => a.name.localeCompare(b.name))) {
    if (type === 'view' || !isBackedUp(name) || exclude.has(name)) continue;
    const col = db.collection(name);
    const indexes = (await col.indexes()).filter((i) => i.name !== '_id_').map(({ v, ns, ...i }) => i);
    yield meta({ t: 'collection', name, options: options ?? {}, indexes });
    counts[name] = 0;
    // promoteValues: false conserve les types BSON (Int32, Double, Long, Binary) jusqu'à la restauration.
    for await (const doc of col.find({}, { promoteValues: false, promoteLongs: false })) {
      counts[name]++;
      yield `D${EJSON.stringify(doc, { relaxed: false })}\n`;
    }
  }
  yield meta({ t: 'end', counts });
}

/** Collections volumineuses et reconstructibles que les modules excluent de la sauvegarde (`noBackup` de leur manifeste). */
export const excludedByManifests = (manifests) => new Set(manifests.flatMap((m) => (m?.noBackup ?? []).map((name) => `mod_${m.id.replaceAll('-', '_')}_${name}`)));

/** Écrit l'archive chiffrée dans `out` (flux en écriture). */
export async function writeArchive({ db, dataDir, keys, passphrase, appVersion, modules = [], out, now = new Date(), exclude = new Set() }) {
  const source = lines({ db, dataDir, keys, appVersion, modules, now, exclude });
  await pipeline(async function* text() { for await (const l of source) yield Buffer.from(l); }, createGzip(), encryptWith(passphrase), out);
}

/**
 * Relit l'archive de bout en bout et vérifie son intégrité. `on.meta(record)` et `on.doc(ejson)` sont appelés au fil de la lecture.
 * Retourne { manifest, keys, files, counts }. Lève BackupError (jamais de contenu dans le message).
 */
export async function readArchive(input, passphrase, on = {}) {
  let manifest = null; let keys = null; let end = null; let current = null;
  const files = []; const counts = {};
  async function handle(line) {
    if (end) throw new BackupError('CORRUPT');
    if (line[0] === 'D') {
      if (!current) throw new BackupError('CORRUPT');
      counts[current]++;
      return on.doc?.(line.slice(1));
    }
    if (line[0] !== 'M') throw new BackupError('CORRUPT');
    const r = EJSON.parse(line.slice(1));
    if (r.t === 'manifest') {
      if (r.format !== FORMAT) throw new BackupError('UNSUPPORTED_FORMAT');
      manifest = r;
    } else if (!manifest) throw new BackupError('CORRUPT');
    else if (r.t === 'keys') keys = r;
    else if (r.t === 'file') { if (DATA_FILES.includes(r.name)) files.push(r); }
    else if (r.t === 'collection') {
      if (!isBackedUp(String(r.name)) || r.name in counts) throw new BackupError('CORRUPT');
      current = r.name; counts[current] = 0;
    } else if (r.t === 'end') end = r;
    else throw new BackupError('CORRUPT');
    return on.meta?.(r);
  }
  try {
    await pipeline(input, decryptWith(passphrase), createGunzip(), async (source) => {
      let rest = [];
      for await (const chunk of source) {
        let from = 0;
        for (let nl = chunk.indexOf(10); nl !== -1; nl = chunk.indexOf(10, from)) {
          rest.push(chunk.subarray(from, nl));
          await handle(Buffer.concat(rest).toString('utf8'));
          rest = []; from = nl + 1;
        }
        if (from < chunk.length) rest.push(chunk.subarray(from));
      }
      if (rest.length) throw new BackupError('TRUNCATED');
    });
  } catch (e) {
    if (e instanceof BackupError || typeof e.code === 'number') throw e; // erreur Mongo : conservée
    if (e.code?.startsWith('Z_') || e instanceof SyntaxError) throw new BackupError('CORRUPT');
    throw e;
  }
  const same = end && Object.keys(end.counts).length === Object.keys(counts).length && Object.entries(counts).every(([k, n]) => Number(end.counts[k]) === n);
  if (!same || !keys) throw new BackupError('TRUNCATED');
  return { manifest, keys, files, counts };
}
