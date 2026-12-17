/**
 * Client NFSv3 (RFC 1813) : portmapper + MOUNT v3 + NFS v3, sur TCP, en AUTH_SYS (uid/gid configurables).
 * Les chemins sont résolus composant par composant depuis la racine de l'export : un lien symbolique n'est jamais suivi.
 * Non pris en charge : NFSv4 seul, Kerberos, ports source privilégiés (exports en mode `secure`).
 */
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { assertSafeHost } from '../../../integrations/net-guard.js';
import { StorageError, toStorageError } from '../../errors.js';
import { join, basename, dirname } from '../../paths.js';
import { Writer, Reader } from './xdr.js';
import { createRpcClient } from './rpc.js';

const PORTMAP = 100000, MOUNT = 100005, NFS = 100003;
const P = { GETATTR: 1, LOOKUP: 3, READ: 6, WRITE: 7, CREATE: 8, MKDIR: 9, REMOVE: 12, RMDIR: 13, RENAME: 14, READDIRPLUS: 17, FSINFO: 19, COMMIT: 21 };
const STATUS = { 1: 'FORBIDDEN', 2: 'NOT_FOUND', 13: 'FORBIDDEN', 17: 'EXISTS', 20: 'NOT_DIR', 21: 'IS_DIR', 22: 'INVALID_INPUT', 27: 'TOO_LARGE', 28: 'QUOTA', 30: 'READ_ONLY', 63: 'INVALID_INPUT', 66: 'NOT_EMPTY', 69: 'QUOTA', 10004: 'UNSUPPORTED' };
const TYPES = { 1: 'file', 2: 'dir', 5: 'link' };
const MAX_CHUNK = 1024 * 1024;

const check = (r) => {
  const s = r.u32();
  if (s !== 0) throw new StorageError(STATUS[s] ?? 'FAILED');
  return r;
};
const fattr = (r) => {
  const type = r.u32();
  r.fixed(16); // mode, nlink, uid, gid
  const size = Number(r.u64());
  r.fixed(40); // used, rdev, fsid, fileid, atime
  const sec = r.u32(), nsec = r.u32();
  r.fixed(8); // ctime
  return { type: TYPES[type] ?? 'other', size, modifiedAt: new Date(sec * 1000 + Math.floor(nsec / 1e6)) };
};
const postAttr = (r) => (r.bool() ? fattr(r) : null);
const postFh = (r) => (r.bool() ? Buffer.from(r.opaque()) : null);
const wcc = (r) => { if (r.bool()) r.fixed(24); postAttr(r); };
const dirop = (fh, name) => new Writer().opaque(fh).str(name);
/** sattr3 : seul le mode est fixé, le reste est laissé au serveur. */
const sattr = (w, mode) => w.bool(true).u32(mode).bool(false).bool(false).bool(false).u32(0).u32(0);
const entry = (path, a) => ({ name: basename(path), path, type: a.type, size: a.type === 'file' ? a.size : null, modifiedAt: a.modifiedAt });

const id = (v, fallback) => {
  if (v === undefined || v === null || v === '') return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new StorageError('NOT_CONFIGURED');
  return n;
};
const portOf = (v) => {
  const n = id(v, 0);
  if (n > 65535) throw new StorageError('NOT_CONFIGURED');
  return n;
};

export async function create(cfg, deps = {}) {
  const host = String(cfg.host ?? '');
  const exportPath = String(cfg.exportPath ?? '');
  if (!exportPath.startsWith('/') || exportPath.split('/').includes('..') || exportPath.includes('\0')) throw new StorageError('NOT_CONFIGURED');
  await assertSafeHost(host).catch((e) => { throw toStorageError(e); });
  const auth = { uid: id(cfg.uid, 65534), gid: id(cfg.gid, 65534) };
  const timeoutMs = deps.timeoutMs ?? 15_000;
  const client = (port, program, version, a = auth) => createRpcClient({ host, port, program, version, auth: a, timeoutMs });

  let mountPort = portOf(cfg.mountPort);
  let nfsPort = portOf(cfg.nfsPort);
  if (!mountPort || !nfsPort) {
    const pm = client(deps.portmapPort ?? 111, PORTMAP, 2, null);
    const getport = async (program) => (await pm.call(3, new Writer().u32(program).u32(3).u32(6).u32(0).build())).u32();
    try {
      mountPort ||= await getport(MOUNT);
      nfsPort ||= await getport(NFS);
    } finally { pm.close(); }
    if (!mountPort || !nfsPort || mountPort > 65535 || nfsPort > 65535) throw new StorageError('UNSUPPORTED');
  }

  const mount = client(mountPort, MOUNT, 3);
  let root;
  try {
    root = Buffer.from(check(await mount.call(1, new Writer().str(exportPath).build())).opaque());
  } finally { mount.close(); }

  const rpc = client(nfsPort, NFS, 3);
  const call = async (proc, w) => check(await rpc.call(proc, w.build()));
  let rsize = 64 * 1024, wsize = 64 * 1024;
  try {
    const r = await call(P.FSINFO, new Writer().opaque(root));
    postAttr(r);
    const rtmax = r.u32(); r.u32(); r.u32();
    const wtmax = r.u32();
    if (rtmax) rsize = Math.min(rtmax, MAX_CHUNK);
    if (wtmax) wsize = Math.min(wtmax, MAX_CHUNK);
  } catch (e) { rpc.close(); throw e; }

  const getattr = async (fh) => fattr(await call(P.GETATTR, new Writer().opaque(fh)));
  const lookup = async (dir, name) => {
    const r = await call(P.LOOKUP, dirop(dir, name));
    const fh = Buffer.from(r.opaque());
    return { fh, attr: postAttr(r) ?? await getattr(fh) };
  };
  const resolve = async (p) => {
    let node = { fh: root, attr: null };
    for (const name of p ? p.split('/') : []) {
      if (node.attr && node.attr.type !== 'dir') throw new StorageError('NOT_DIR');
      node = await lookup(node.fh, name);
    }
    return { fh: node.fh, attr: node.attr ?? await getattr(node.fh) };
  };
  const resolveDir = async (p) => {
    const node = await resolve(p);
    if (node.attr.type !== 'dir') throw new StorageError('NOT_DIR');
    return node.fh;
  };
  const list = async (p) => {
    const dir = await resolveDir(p);
    const entries = [];
    let cookie = 0n, verf = Buffer.alloc(8), eof = false;
    while (!eof) {
      const r = await call(P.READDIRPLUS, new Writer().opaque(dir).u64(cookie).fixed(verf).u32(32 * 1024).u32(256 * 1024));
      postAttr(r);
      verf = Buffer.from(r.fixed(8));
      let got = 0;
      while (r.bool()) {
        r.u64();
        const name = r.str();
        cookie = r.u64();
        const attr = postAttr(r);
        postFh(r);
        got++;
        if (name === '.' || name === '..' || name.includes('/')) continue;
        entries.push(entry(join(p, name), attr ?? (await lookup(dir, name)).attr));
      }
      eof = r.bool();
      if (!eof && !got) throw new StorageError('FAILED'); // serveur qui n'avance pas
    }
    return entries;
  };
  const unlink = (dir, name, proc = P.REMOVE) => call(proc, dirop(dir, name));

  async function* chunks(fh, signal) {
    let offset = 0;
    for (;;) {
      if (signal?.aborted) throw new StorageError('ABORTED');
      const r = await call(P.READ, new Writer().opaque(fh).u64(offset).u32(rsize));
      postAttr(r);
      r.u32();
      const eof = r.bool();
      const data = r.opaque();
      if (data.length) yield data;
      offset += data.length;
      if (eof) return;
      if (!data.length) throw new StorageError('FAILED');
    }
  }

  return {
    capabilities: { mkdir: 'native', rename: 'native', serverCopy: false, mtime: true },
    list: async (p) => ({ entries: await list(p), cursor: null }),
    stat: async (p) => entry(p, (await resolve(p)).attr),
    read: async (p, { signal } = {}) => {
      const { fh, attr } = await resolve(p);
      if (attr.type === 'dir') throw new StorageError('IS_DIR');
      if (attr.type !== 'file') throw new StorageError('UNSUPPORTED');
      return { stream: Readable.from(chunks(fh, signal), { objectMode: false }), size: attr.size };
    },
    write: async (p, stream, { signal } = {}) => {
      const stop = () => stream.destroy(new StorageError('ABORTED'));
      if (signal?.aborted) { stop(); throw new StorageError('ABORTED'); }
      signal?.addEventListener('abort', stop, { once: true });
      stream.on('error', () => {}); // l'erreur est relevée par l'itération ci-dessous
      let dir, tmp = null;
      try {
        dir = await resolveDir(dirname(p));
        const name = `.ologicos-tmp-${randomBytes(6).toString('hex')}`;
        const r = await call(P.CREATE, sattr(dirop(dir, name).u32(1), 0o644));
        tmp = name;
        const fh = postFh(r) ?? (await lookup(dir, name)).fh;
        let offset = 0, verifier = null;
        const sameServer = (v) => {
          verifier ??= Buffer.from(v);
          // Vérificateur changé : le serveur a redémarré, les écritures non validées sont perdues.
          if (!verifier.equals(v)) throw new StorageError('FAILED');
        };
        for await (const raw of stream) {
          let data = Buffer.from(raw);
          while (data.length) {
            if (signal?.aborted) throw new StorageError('ABORTED');
            const part = data.subarray(0, wsize);
            const res = await call(P.WRITE, new Writer().opaque(fh).u64(offset).u32(part.length).u32(0).opaque(part));
            wcc(res);
            const n = res.u32();
            res.u32();
            sameServer(res.fixed(8));
            if (!n || n > part.length) throw new StorageError('FAILED');
            offset += n;
            data = data.subarray(n);
          }
        }
        if (signal?.aborted) throw new StorageError('ABORTED');
        if (offset) {
          const res = await call(P.COMMIT, new Writer().opaque(fh).u64(0).u32(0));
          wcc(res);
          sameServer(res.fixed(8));
        }
        await call(P.RENAME, dirop(dir, name).opaque(dir).str(basename(p)));
      } catch (e) {
        stream.destroy();
        if (tmp) await unlink(dir, tmp).catch(() => {});
        throw signal?.aborted ? new StorageError('ABORTED') : toStorageError(e);
      } finally { signal?.removeEventListener('abort', stop); }
    },
    mkdir: async (p) => { await call(P.MKDIR, sattr(dirop(await resolveDir(dirname(p)), basename(p)), 0o755)); },
    rename: async (from, to) => {
      const [a, b] = [await resolveDir(dirname(from)), await resolveDir(dirname(to))];
      await call(P.RENAME, dirop(a, basename(from)).opaque(b).str(basename(to)));
    },
    remove: async (p) => {
      const { attr } = await resolve(p);
      await unlink(await resolveDir(dirname(p)), basename(p), attr.type === 'dir' ? P.RMDIR : P.REMOVE);
    },
    close: async () => { rpc.close(); },
  };
}
