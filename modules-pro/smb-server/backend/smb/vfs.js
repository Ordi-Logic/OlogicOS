import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { randomBytes } from 'node:crypto';
import { ST } from './wire.js';

/** Erreur portant directement un statut NT (chemins invalides, droits…). */
export class SmbError extends Error {
  constructor(status) { super(`NT_${status.toString(16)}`); this.name = 'SmbError'; this.status = status; }
}

// eslint-disable-next-line no-control-regex
const BAD_CHARS = /[\x00-\x1f"*:<>?|/]/;

/**
 * Chemin SMB (`FOLDER1\dossier\fichier`) → segments. Refuse `..`, `.`, flux alternatifs (`:`), jokers, octets de contrôle,
 * segments démesurés : le chemin n'atteint jamais un pilote sans être passé par ici.
 */
export function splitPath(p) {
  if (typeof p !== 'string' || p.length > 4096) throw new SmbError(ST.OBJECT_NAME_INVALID);
  const parts = p.split('\\').filter((s) => s !== '');
  for (const s of parts) {
    if (s === '.' || s === '..' || BAD_CHARS.test(s) || Buffer.byteLength(s) > 255 || /[. ]$/.test(s)) throw new SmbError(ST.OBJECT_NAME_INVALID);
  }
  return parts;
}

/** Joker DOS (`*`, `?`, `<`, `>`, `"`) → expression régulière insensible à la casse. `null` = tout. */
export function patternToRegExp(pattern) {
  if (!pattern || pattern === '*' || pattern === '*.*' || pattern === '<') return null;
  let re = '';
  for (const ch of pattern) {
    if (ch === '*' || ch === '<') re += '.*';
    else if (ch === '?' || ch === '>' || ch === '"') re += '.';
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 'i');
}

export const joinRel = (segs) => segs.join('/');

/**
 * Résout `segs` sous la racine du handle en tolérant la casse (SMB est insensible à la casse, les stockages non).
 * Retourne { entry, segs } (segments réels), ou { entry: null, parent, leaf } si seul le dernier segment manque ;
 * lève OBJECT_PATH_NOT_FOUND si un dossier intermédiaire manque.
 */
export async function lookup(handle, segs) {
  if (segs.length === 0) return { entry: { type: 'dir', size: null, modifiedAt: null, name: '' }, segs: [] };
  try { return { entry: await handle.stat(joinRel(segs)), segs }; } catch (e) { if (e.code !== 'NOT_FOUND') throw e; }
  const real = [];
  for (let i = 0; i < segs.length; i++) {
    const last = i === segs.length - 1;
    const direct = [...real, segs[i]];
    try {
      const st = await handle.stat(joinRel(direct));
      if (last) return { entry: st, segs: direct };
      if (st.type !== 'dir') throw new SmbError(ST.OBJECT_PATH_NOT_FOUND);
      real.push(segs[i]); continue;
    } catch (e) { if (e.code !== 'NOT_FOUND') throw e; }
    let list;
    try { list = await handle.listAll(joinRel(real)); } catch (e) { if (e.code === 'NOT_FOUND' || e.code === 'NOT_DIR') throw new SmbError(ST.OBJECT_PATH_NOT_FOUND); throw e; }
    const want = segs[i].toLowerCase();
    const hit = list.find((x) => x.name.toLowerCase() === want);
    if (!hit) { if (last) return { entry: null, parent: real, leaf: segs[i] }; throw new SmbError(ST.OBJECT_PATH_NOT_FOUND); }
    real.push(hit.name);
    if (last) return { entry: hit, segs: real };
    if (hit.type !== 'dir') throw new SmbError(ST.OBJECT_PATH_NOT_FOUND);
  }
  return { entry: null, parent: real, leaf: segs.at(-1) };
}

/**
 * Tampon d'écriture d'un fichier ouvert. Les pilotes (GridFS, S3, SFTP…) n'écrivent pas par décalage : les écritures SMB
 * vont dans un fichier temporaire local, envoyé au pilote à la fermeture (`flush`). Un fichier existant n'est rapatrié
 * qu'à la première écriture partielle (`materialize`).
 */
export function createSpool({ tmpDir = os.tmpdir(), maxBytes }) {
  let fh = null; let file = null; let size = 0; let loaded = false; let dirty = false;
  const ensure = async () => {
    if (fh) return;
    file = path.join(tmpDir, `olo-smb-${randomBytes(8).toString('hex')}`);
    fh = await fs.open(file, 'wx', 0o600);
  };
  return {
    get dirty() { return dirty; },
    get loaded() { return loaded; },
    get size() { return size; },
    /** Début de contenu vide (création, troncature). */
    async reset() { await ensure(); await fh.truncate(0); size = 0; loaded = true; dirty = true; },
    /** Rapatrie le contenu existant avant une modification partielle. */
    async materialize(readAll) {
      if (loaded) return;
      await ensure();
      let n = 0;
      const stream = await readAll();
      if (stream) for await (const chunk of stream) { await fh.write(chunk, 0, chunk.length, n); n += chunk.length; if (n > maxBytes) throw new SmbError(ST.FILE_TOO_LARGE); }
      size = n; loaded = true;
    },
    async write(data, offset) {
      if (offset + data.length > maxBytes) throw new SmbError(ST.FILE_TOO_LARGE);
      await ensure();
      await fh.write(data, 0, data.length, offset);
      size = Math.max(size, offset + data.length); dirty = true;
    },
    async truncate(n) {
      if (n > maxBytes) throw new SmbError(ST.FILE_TOO_LARGE);
      await ensure(); await fh.truncate(n); size = n; dirty = true;
    },
    async read(offset, length) {
      const out = Buffer.alloc(Math.max(0, Math.min(length, size - offset)));
      if (out.length) await fh.read(out, 0, out.length, offset);
      return out;
    },
    /** Envoie le contenu au pilote (`handle.write`) puis efface le temporaire. */
    async flush(handle, rel) {
      if (!dirty) return;
      const stream = size === 0 ? Readable.from([]) : createReadStream(file, { start: 0, end: size - 1 });
      await handle.write(rel, stream, { overwrite: true, size });
      dirty = false;
    },
    async dispose() { const f = file; const h = fh; fh = null; file = null; await h?.close().catch(() => {}); if (f) await fs.rm(f, { force: true }).catch(() => {}); },
  };
}

/** Lit un fichier du pilote en flux (pour `materialize`). */
export const readAllOf = (handle, rel) => async () => (await handle.read(rel)).stream;
