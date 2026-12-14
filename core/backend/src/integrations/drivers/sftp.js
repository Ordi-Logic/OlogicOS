import path from 'node:path';
import { Readable } from 'node:stream';
import { IntegrationError } from '../errors.js';
import { normalizeFingerprint } from '../../connectors/ssh.js';
import { assertSafeHost } from '../net-guard.js';
import { logicalPath, folderSegments, toBody, streamToBuffer, MAX_LIST, MAX_UPLOAD_BYTES } from './storage-common.js';

/** SFTP : connexion éphémère par opération (pas de session longue), empreinte hôte épinglable, chemins confinés à `basePath`. */
export async function create(cfg, deps) {
  await assertSafeHost(cfg.host);
  const base = path.posix.normalize(cfg.basePath || '/');
  const remote = (logical) => {
    const p = path.posix.join(base, ...folderSegments(logical));
    if (p !== base && !p.startsWith(base === '/' ? '/' : `${base}/`)) throw new IntegrationError('INVALID_INPUT');
    return p;
  };
  const pinned = cfg.hostKeySha256 ? normalizeFingerprint(cfg.hostKeySha256) : null;
  const make = deps.factories?.sftp ?? (async () => new (await import('ssh2-sftp-client')).default());
  async function withClient(fn) {
    const c = await make();
    try {
      await c.connect({
        host: cfg.host, port: cfg.port ?? 22, username: cfg.username, readyTimeout: 10_000,
        ...(cfg.privateKey ? { privateKey: cfg.privateKey, ...(cfg.passphrase ? { passphrase: cfg.passphrase } : {}) } : { password: cfg.password }),
        ...(pinned ? { hostHash: 'sha256', hostVerifier: (h) => normalizeFingerprint(h) === pinned } : {}),
      });
      return await fn(c);
    } finally { await c.end().catch(() => {}); }
  }
  const entry = (rel, f) => ({ id: rel, path: rel, name: f.name, size: f.size, modifiedAt: f.modifyTime ? new Date(f.modifyTime) : null });
  return {
    async upload({ path: dir, filename, body }) {
      const logical = logicalPath(dir, filename);
      const b = toBody(body);
      const data = b.buffer ?? await streamToBuffer(b.stream());
      return withClient(async (c) => {
        const target = remote(logical); const tmp = `${target}.tmp-${Date.now().toString(36)}`;
        await c.mkdir(path.posix.dirname(target), true);
        try { await c.put(data, tmp); await c.posixRename(tmp, target); } catch (e) { await c.delete(tmp).catch(() => {}); throw e; }
        return { id: logical, path: logical, size: data.length };
      });
    },
    async download(idOrPath) {
      return withClient(async (c) => {
        const p = remote(idOrPath);
        const st = await c.stat(p).catch(() => null);
        if (!st || !st.isFile) throw new IntegrationError('NOT_FOUND');
        if (st.size > MAX_UPLOAD_BYTES) throw new IntegrationError('TOO_LARGE');
        const buf = await c.get(p);
        return { stream: Readable.from([Buffer.from(buf)]), filename: path.posix.basename(p), size: st.size, contentType: null };
      });
    },
    async list(prefix = '') {
      return withClient(async (c) => {
        const start = remote(prefix); const out = [];
        const walk = async (dir, depth) => {
          for (const f of await c.list(dir)) {
            if (out.length >= MAX_LIST) return;
            const full = path.posix.join(dir, f.name);
            if (f.type === 'd') { if (depth < 4) await walk(full, depth + 1); } else if (f.type === '-') out.push(entry(path.posix.relative(base, full), f));
          }
        };
        if (!(await c.exists(start))) return [];
        await walk(start, 0);
        return out;
      });
    },
    async delete(idOrPath) {
      return withClient(async (c) => {
        const p = remote(idOrPath);
        if ((await c.exists(p)) !== '-') throw new IntegrationError('NOT_FOUND');
        await c.delete(p);
        return { ok: true };
      });
    },
  };
}
