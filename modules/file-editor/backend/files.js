// Lecture / écriture d'un fichier texte à travers un handle `ctx.storage`. Partagé par les routes et l'outil MCP.
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';

export const MAX_BYTES = 5 * 1024 * 1024;
export const fail = (code) => Object.assign(new Error(code), { code });
const hashOf = (buf) => createHash('sha256').update(buf).digest('hex');

async function readBytes(h, path) {
  const { stream, size } = await h.read(path);
  try {
    if (size > MAX_BYTES) throw fail('TOO_LARGE');
    const chunks = []; let n = 0;
    for await (const c of stream) {
      n += c.length;
      if (n > MAX_BYTES) throw fail('TOO_LARGE');
      chunks.push(Buffer.from(c));
    }
    return Buffer.concat(chunks);
  } finally { stream.destroy?.(); }
}

/** Contenu UTF-8 exact (BOM compris) et empreinte des octets. Binaire ou autre encodage → UNSUPPORTED. */
export async function readText(h, path) {
  const buf = await readBytes(h, path);
  if (buf.includes(0)) throw fail('UNSUPPORTED');
  let content;
  try { content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf); } catch { throw fail('UNSUPPORTED'); }
  return { content, hash: hashOf(buf), size: buf.length };
}

async function write(h, path, content, overwrite) {
  const buf = Buffer.from(content, 'utf8');
  if (buf.length > MAX_BYTES) throw fail('TOO_LARGE');
  if (buf.includes(0)) throw fail('UNSUPPORTED');
  await h.write(path, Readable.from([buf]), { overwrite, size: buf.length });
  return { hash: hashOf(buf), size: buf.length };
}

// Vérification de l'empreinte puis écriture : sérialisées par fichier, sinon deux enregistrements simultanés passeraient tous deux.
const locks = new Map();
export async function withLock(key, fn) {
  const prev = locks.get(key) ?? Promise.resolve();
  const run = prev.then(fn);
  const tail = run.then(() => {}, () => {});
  locks.set(key, tail);
  try { return await run; } finally { if (locks.get(key) === tail) locks.delete(key); }
}
const keyOf = (h, path) => `${h.ref}\0${path}`;

/**
 * `create` : le fichier ne doit pas exister. `baseHash` : il doit être resté tel qu'à l'ouverture. `force` : écrasement assumé.
 */
export function saveText(h, path, content, { baseHash = null, create = false, force = false } = {}) {
  return withLock(keyOf(h, path), async () => {
    if (force) return write(h, path, content, true);
    if (create) return write(h, path, content, false);
    if (!baseHash) throw fail('INVALID_INPUT');
    let current = null;
    try { current = (await readText(h, path)).hash; } catch (e) {
      // Disparu, devenu binaire, trop gros ou remplacé par un dossier : dans tous les cas il a changé.
      if (!['NOT_FOUND', 'UNSUPPORTED', 'TOO_LARGE', 'IS_DIR'].includes(e?.code)) throw e;
    }
    if (current !== baseHash) throw fail('CONFLICT');
    return write(h, path, content, true);
  });
}

/** Remplace l'unique occurrence de `find`. */
export function replaceText(h, path, find, replacement) {
  return withLock(keyOf(h, path), async () => {
    const { content } = await readText(h, path);
    const at = content.indexOf(find);
    if (at < 0) throw fail('NO_MATCH');
    if (content.indexOf(find, at + 1) >= 0) throw fail('AMBIGUOUS');
    return write(h, path, content.slice(0, at) + replacement + content.slice(at + find.length), true);
  });
}
