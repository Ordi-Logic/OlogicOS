import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { randomBytes } from 'node:crypto';

export class TooLargeError extends Error { constructor() { super('FILE_TOO_LARGE'); this.code = 'FILE_TOO_LARGE'; } }

/**
 * Tampon d'écriture d'un fichier : les pilotes (GridFS, S3, SFTP…) n'écrivent pas par décalage. Les WRITE NFS vont dans un fichier
 * temporaire local (0600), envoyé au pilote par `flush` (COMMIT, écriture stable, inactivité, fermeture de la dernière connexion).
 */
export function createSpool({ tmpDir = os.tmpdir(), maxBytes }) {
  let fh = null; let file = null; let size = 0; let loaded = false; let dirty = false;
  const ensure = async () => {
    if (fh) return;
    file = path.join(tmpDir, `olo-nfs-${randomBytes(8).toString('hex')}`);
    fh = await fs.open(file, 'wx', 0o600);
  };
  return {
    get dirty() { return dirty; },
    get loaded() { return loaded; },
    get size() { return size; },
    async reset() { await ensure(); await fh.truncate(0); size = 0; loaded = true; dirty = true; },
    async materialize(readAll) {
      if (loaded) return;
      await ensure();
      let n = 0;
      const stream = await readAll();
      if (stream) for await (const chunk of stream) { await fh.write(chunk, 0, chunk.length, n); n += chunk.length; if (n > maxBytes) throw new TooLargeError(); }
      size = n; loaded = true;
    },
    async write(data, offset) {
      if (offset + data.length > maxBytes) throw new TooLargeError();
      await ensure();
      await fh.write(data, 0, data.length, offset);
      size = Math.max(size, offset + data.length); dirty = true;
    },
    async truncate(n) {
      if (n > maxBytes) throw new TooLargeError();
      await ensure(); await fh.truncate(n); size = n; dirty = true;
    },
    async read(offset, length) {
      const out = Buffer.alloc(Math.max(0, Math.min(length, size - offset)));
      if (out.length) await fh.read(out, 0, out.length, offset);
      return out;
    },
    async flush(view, rel) {
      if (!dirty) return;
      const stream = size === 0 ? Readable.from([]) : createReadStream(file, { start: 0, end: size - 1 });
      await view.write(rel, stream, { overwrite: true, size });
      dirty = false;
    },
    async dispose() { const f = file; const h = fh; fh = null; file = null; await h?.close().catch(() => {}); if (f) await fs.rm(f, { force: true }).catch(() => {}); },
  };
}
