import fs from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { IntegrationError } from '../errors.js';
import { resolveUnder } from '../net-guard.js';
import { logicalPath, folderSegments, toBody, pipeline, MAX_LIST } from './storage-common.js';

export const create = (cfg) => {
  const root = cfg.basePath;
  const rel = (abs, real) => path.relative(real, abs).split(path.sep).join('/');
  return {
    async upload({ path: dir, filename, body }) {
      const logical = logicalPath(dir, filename);
      await fs.mkdir(path.join(root, ...folderSegments(dir)), { recursive: true }).catch((e) => { throw e.code === 'ENOENT' ? new IntegrationError('NOT_CONFIGURED') : e; });
      const target = await resolveUnder(root, logical);
      const tmp = `${target}.tmp-${randomBytes(6).toString('hex')}`;
      const b = toBody(body);
      try { await pipeline(b.stream(), createWriteStream(tmp, { flags: 'wx', mode: 0o640 })); await fs.rename(tmp, target); }
      catch (e) { await fs.rm(tmp, { force: true }); throw e; }
      const st = await fs.stat(target);
      return { id: logical, path: logical, size: st.size };
    },
    async download(idOrPath) {
      const target = await resolveUnder(root, idOrPath, { allowMissingLeaf: false });
      const st = await fs.stat(target);
      if (!st.isFile()) throw new IntegrationError('NOT_FOUND');
      return { stream: createReadStream(target), filename: path.basename(target), size: st.size, contentType: null };
    },
    async list(prefix = '') {
      const start = await resolveUnder(root, prefix).catch((e) => { throw e; });
      const real = await fs.realpath(root);
      const out = [];
      const walk = async (dir, depth) => {
        let entries; try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
          if (out.length >= MAX_LIST) return;
          const p = path.join(dir, e.name);
          if (e.isSymbolicLink() || /\.tmp-[0-9a-f]{12}$/.test(e.name)) continue;
          if (e.isDirectory()) { if (depth < 8) await walk(p, depth + 1); continue; }
          if (!e.isFile()) continue;
          const st = await fs.stat(p);
          out.push({ id: rel(p, real), path: rel(p, real), name: e.name, size: st.size, modifiedAt: st.mtime });
        }
      };
      const st = await fs.stat(start).catch(() => null);
      if (!st) return [];
      if (st.isDirectory()) await walk(start, 0);
      else {
        // Préfixe partiel (début de nom de fichier) : on liste le dossier parent puis on filtre.
        await walk(path.dirname(start), 0);
        return out.filter((f) => f.path.startsWith(String(prefix).replace(/^\/+/, '')));
      }
      return out;
    },
    async delete(idOrPath) {
      const target = await resolveUnder(root, idOrPath, { allowMissingLeaf: false });
      const st = await fs.stat(target);
      if (!st.isFile()) throw new IntegrationError('NOT_FOUND');
      await fs.unlink(target);
      return { ok: true };
    },
  };
};
