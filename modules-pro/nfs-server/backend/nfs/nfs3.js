import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { Writer } from './xdr.js';
import { RpcError, ACCEPT } from './rpc-server.js';
import { createHandles, fileIdOf, HANDLE_MAX } from './handles.js';
import { createSpool, TooLargeError } from './spool.js';

export const NFS_PROGRAM = 100003;

export const S = {
  OK: 0, PERM: 1, NOENT: 2, IO: 5, ACCES: 13, EXIST: 17, NODEV: 19, NOTDIR: 20, ISDIR: 21, INVAL: 22, FBIG: 27, ROFS: 30,
  NAMETOOLONG: 63, NOTEMPTY: 66, STALE: 70, BADHANDLE: 10001, NOTSUPP: 10004, TOOSMALL: 10005, SERVERFAULT: 10006,
};
class NfsErr extends Error { constructor(status) { super(`NFS_${status}`); this.status = status; } }
const CODES = { NOT_FOUND: S.NOENT, EXISTS: S.EXIST, NOT_DIR: S.NOTDIR, IS_DIR: S.ISDIR, NOT_EMPTY: S.NOTEMPTY, INVALID_INPUT: S.INVAL, READ_ONLY: S.ROFS, FORBIDDEN: S.ACCES, AUTH: S.ACCES, FILE_TOO_LARGE: S.FBIG, TOO_LARGE: S.FBIG };
const statusOf = (e) => (e instanceof NfsErr ? e.status : (CODES[e?.code] ?? S.IO));

const RTMAX = 1024 * 1024;
const IDLE_FLUSH_MS = 4_000;
const FAIL = { 1: 'none', 2: 'wcc', 7: 'wcc', 8: 'wcc', 9: 'wcc', 10: 'wcc', 11: 'wcc', 12: 'wcc', 13: 'wcc', 14: 'wcc2', 15: 'link', 21: 'wcc' }; // les autres : post_op_attr
const FAIL_BOOLS = { none: 0, attr: 1, wcc: 2, wcc2: 4, link: 3 };

// eslint-disable-next-line no-control-regex
const BAD_NAME = /[/\x00]/;
const validName = (n) => typeof n === 'string' && n !== '' && n !== '.' && n !== '..' && !BAD_NAME.test(n) && Buffer.byteLength(n) <= 255;
const join = (rel, name) => (rel ? `${rel}/${name}` : name);
const parentOf = (rel) => rel.split('/').slice(0, -1).join('/');
const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const secs = (d) => { const t = d ? new Date(d).getTime() : 0; return Number.isFinite(t) ? Math.max(0, Math.floor(t / 1000)) : 0; };

/**
 * Moteur NFSv3 d'une instance. Il ne connaît ni `ctx` ni le cœur :
 *  - `exports()` → [{ name }] (l'index dans la liste est celui des handles) ;
 *  - `authorize(ip, cred, exportName)` → null (refus) ou { level: 'read'|'write', uid, gid, view } ; appelé à CHAQUE requête ;
 *  - `view` : { stat, listAll, read, write, mkdir, rename, remove } relatifs à la racine de l'export.
 */
export function createNfsEngine({ secret, exports, authorize, tmpDir, maxFileBytes, hooks = {}, log = {} }) {
  const handles = createHandles(secret);
  const verifier = randomBytes(8); // change à chaque démarrage / bascule : les clients renvoient alors leurs écritures non validées
  const spools = new Map(); // `${idx}\0${rel}` → { sp, view, rel, timer, busy }
  const exclusive = new Map(); // CREATE EXCLUSIVE : `${idx}\0${rel}` → verifier hex
  const names = () => exports().map((e) => e.name);
  const skey = (idx, rel) => `${idx}\0${rel}`;
  let verf = verifier;

  // --- contexte d'un appel ------------------------------------------------------------------------------------------------
  async function resolve(fhBuf, call, { need = 'read' } = {}) {
    const d = handles.decode(fhBuf, names());
    if (!d) throw new NfsErr(S.BADHANDLE);
    const name = names()[d.idx];
    const p = await authorize(call.ip, call.cred, name);
    if (!p || p.level === 'none') throw new NfsErr(S.ACCES);
    if (need === 'write' && p.level !== 'write') throw new NfsErr(S.ROFS);
    return { ...d, name, p, view: p.view };
  }
  const fh = (c, rel) => handles.encode(c.idx, c.name, rel);

  const rootEntry = { type: 'dir', size: 0, modifiedAt: null };
  async function entryOf(c, rel) {
    const e = rel === '' ? rootEntry : await c.view.stat(rel);
    const s = spools.get(skey(c.idx, rel));
    return s && e.type === 'file' ? { ...e, size: s.sp.size } : e;
  }

  function fattr(w, c, rel, e) {
    const dir = e.type === 'dir';
    const rw = c.p.level === 'write';
    const t = secs(e.modifiedAt);
    const size = dir ? 4096 : Number(e.size ?? 0);
    w.u32(dir ? 2 : 1).u32(dir ? (rw ? 0o755 : 0o555) : (rw ? 0o644 : 0o444)).u32(dir ? 2 : 1).u32(c.p.uid).u32(c.p.gid)
      .u64(size).u64(Math.ceil(size / 4096) * 4096).u32(0).u32(0).u64(1).u64(fileIdOf(c.name, rel))
      .u32(t).u32(0).u32(t).u32(0).u32(t).u32(0);
  }
  const postOp = (w, c, rel, e) => { if (e) { w.bool(true); fattr(w, c, rel, e); } else w.bool(false); return w; };
  const wcc = (w, c, rel, e) => { w.bool(false); return postOp(w, c, rel, e); };
  async function tryEntry(c, rel) { try { return await entryOf(c, rel); } catch { return null; } }

  // --- tampons d'écriture -------------------------------------------------------------------------------------------------
  async function flushOne(key) {
    const s = spools.get(key);
    if (!s) return;
    if (s.timer) { clearTimeout(s.timer); s.timer = null; }
    while (s.busy) await s.busy.catch(() => {});
    s.busy = (async () => { await s.sp.flush(s.view, s.rel); })();
    try { await s.busy; } catch (e) { spools.delete(key); await s.sp.dispose(); verf = randomBytes(8); throw e; } finally { s.busy = null; }
    if (spools.get(key) === s) { spools.delete(key); await s.sp.dispose(); }
  }
  async function dropSpool(key) {
    const s = spools.get(key);
    if (!s) return;
    if (s.timer) clearTimeout(s.timer);
    spools.delete(key);
    await s.sp.dispose();
  }
  function arm(key) {
    const s = spools.get(key);
    if (!s) return;
    if (s.timer) clearTimeout(s.timer);
    s.timer = setTimeout(() => { flushOne(key).catch((e) => log.warn?.({ code: e?.code ?? 'IO' }, 'nfs flush failed')); }, IDLE_FLUSH_MS);
    s.timer.unref?.();
  }
  async function spoolFor(c, rel, { truncate = false } = {}) {
    const key = skey(c.idx, rel);
    let s = spools.get(key);
    if (s) return s;
    const st = await c.view.stat(rel);
    if (st.type !== 'file') throw new NfsErr(S.ISDIR);
    const sp = createSpool({ tmpDir, maxBytes: maxFileBytes });
    s = { sp, view: c.view, rel, timer: null, busy: null };
    try {
      if (truncate || !Number(st.size)) await sp.reset();
      else await sp.materialize(async () => (await c.view.read(rel)).stream);
    } catch (e) { await sp.dispose(); throw e; }
    spools.set(key, s);
    return s;
  }
  async function settleDir(c, rel) { // un renommage / suppression ne doit jamais croiser une écriture en attente
    const pre = skey(c.idx, rel);
    for (const key of [...spools.keys()]) if (key === pre || key.startsWith(`${pre}/`)) await flushOne(key);
  }
  async function dropUnder(c, rel) {
    const pre = skey(c.idx, rel);
    for (const key of [...spools.keys()]) if (key === pre || key.startsWith(`${pre}/`)) await dropSpool(key);
  }

  // --- décodage des arguments ------------------------------------------------------------------------------------------------
  const readFh = (r) => r.opaque(HANDLE_MAX);
  function sattr(r) {
    const o = {};
    if (r.bool()) o.mode = r.u32();
    if (r.bool()) o.uid = r.u32();
    if (r.bool()) o.gid = r.u32();
    if (r.bool()) o.size = r.u64();
    const t = (k) => { const how = r.u32(); if (how === 2) { r.u32(); r.u32(); } o[k] = how; };
    t('atime'); t('mtime');
    return o;
  }
  const nameArg = (r) => { const n = r.str(1024); if (Buffer.byteLength(n) > 255) throw new NfsErr(S.NAMETOOLONG); if (!validName(n)) throw new NfsErr(S.INVAL); return n; };
  const dirOf = async (c, rel) => { const e = await entryOf(c, rel); if (e.type !== 'dir') throw new NfsErr(S.NOTDIR); return e; };

  // --- procédures ------------------------------------------------------------------------------------------------------------
  const PROCS = {
    0: async () => Buffer.alloc(0),

    1: async (r, call) => { // GETATTR
      const c = await resolve(readFh(r), call);
      const w = new Writer().u32(S.OK); fattr(w, c, c.rel, await entryOf(c, c.rel)); return w.build();
    },

    2: async (r, call) => { // SETATTR : seule la taille est appliquée (droits et propriétaires sont fixés par le serveur)
      const c = await resolve(readFh(r), call, { need: 'write' });
      const a = sattr(r);
      if (r.bool()) { r.u32(); r.u32(); }
      const e = await entryOf(c, c.rel);
      if (a.size !== undefined) {
        if (e.type !== 'file') throw new NfsErr(S.ISDIR);
        if (a.size > BigInt(maxFileBytes)) throw new NfsErr(S.FBIG);
        const s = await spoolFor(c, c.rel, { truncate: a.size === 0n });
        if (a.size !== 0n && BigInt(s.sp.size) !== a.size) await s.sp.truncate(Number(a.size));
        arm(skey(c.idx, c.rel));
      }
      return wcc(new Writer().u32(S.OK), c, c.rel, await tryEntry(c, c.rel)).build();
    },

    3: async (r, call) => { // LOOKUP
      const c = await resolve(readFh(r), call);
      const raw = r.str(1024);
      if (Buffer.byteLength(raw) > 255) throw new NfsErr(S.NAMETOOLONG);
      await dirOf(c, c.rel);
      let rel;
      if (raw === '.') rel = c.rel; else if (raw === '..') rel = parentOf(c.rel); else if (validName(raw)) rel = join(c.rel, raw); else throw new NfsErr(S.NOENT);
      const e = await entryOf(c, rel);
      const w = new Writer().u32(S.OK).opaque(fh(c, rel));
      postOp(w, c, rel, e); postOp(w, c, c.rel, await tryEntry(c, c.rel));
      return w.build();
    },

    4: async (r, call) => { // ACCESS
      const c = await resolve(readFh(r), call);
      const want = r.u32();
      const e = await entryOf(c, c.rel);
      const rw = c.p.level === 'write';
      const grant = (e.type === 'dir' ? 0x01 | 0x02 : 0x01 | 0x20) | (rw ? (e.type === 'dir' ? 0x04 | 0x08 | 0x10 : 0x04 | 0x08) : 0);
      return postOp(new Writer().u32(S.OK), c, c.rel, e).u32(want & grant).build();
    },

    5: async (r, call) => { await resolve(readFh(r), call); throw new NfsErr(S.INVAL); }, // READLINK : aucun lien symbolique

    6: async (r, call) => { // READ
      const c = await resolve(readFh(r), call);
      const offset = r.u64(); const count = Math.min(r.u32(), RTMAX);
      const e = await entryOf(c, c.rel);
      if (e.type === 'dir') throw new NfsErr(S.ISDIR);
      const size = Number(e.size ?? 0);
      const off = Number(offset);
      if (!Number.isSafeInteger(off)) throw new NfsErr(S.INVAL);
      let data = Buffer.alloc(0);
      const s = spools.get(skey(c.idx, c.rel));
      if (s?.sp.loaded) data = await s.sp.read(off, count);
      else if (count > 0 && off < size) {
        const { stream } = await c.view.read(c.rel, { range: { start: off, end: Math.min(size, off + count) - 1 } });
        const parts = []; let n = 0;
        for await (const chunk of stream) { parts.push(Buffer.from(chunk)); n += chunk.length; if (n >= count) break; }
        data = Buffer.concat(parts).subarray(0, count);
      }
      hooks.read?.(data.length);
      const w = postOp(new Writer().u32(S.OK), c, c.rel, e);
      return w.u32(data.length).bool(off + data.length >= size).opaque(data).build();
    },

    7: async (r, call) => { // WRITE
      const c = await resolve(readFh(r), call, { need: 'write' });
      const offset = r.u64(); r.u32(); const stable = r.u32();
      const data = r.opaque(RTMAX + 4096);
      const off = Number(offset);
      if (!Number.isSafeInteger(off) || off + data.length > maxFileBytes) throw new NfsErr(S.FBIG);
      const e = await entryOf(c, c.rel);
      if (e.type === 'dir') throw new NfsErr(S.ISDIR);
      const key = skey(c.idx, c.rel);
      const s = await spoolFor(c, c.rel);
      await s.sp.write(data, off);
      hooks.write?.(data.length);
      if (stable !== 0) await flushOne(key); else arm(key);
      const w = wcc(new Writer().u32(S.OK), c, c.rel, await tryEntry(c, c.rel));
      return w.u32(data.length).u32(stable !== 0 ? 2 : 0).raw(verf).build();
    },

    8: async (r, call) => { // CREATE
      const c = await resolve(readFh(r), call, { need: 'write' });
      const name = nameArg(r);
      const mode = r.u32();
      let a = {}; let xv = null;
      if (mode === 2) xv = r.fixed(8).toString('hex'); else a = sattr(r);
      await dirOf(c, c.rel);
      const rel = join(c.rel, name);
      const key = skey(c.idx, rel);
      let cur = null;
      try { cur = await c.view.stat(rel); } catch (e) { if (e?.code !== 'NOT_FOUND') throw e; }
      if (cur) {
        if (mode === 1) throw new NfsErr(S.EXIST);
        if (mode === 2 && exclusive.get(key) !== xv) throw new NfsErr(S.EXIST);
        if (cur.type === 'dir') throw new NfsErr(S.ISDIR);
        if (mode === 0 && a.size === 0n) { const s = await spoolFor(c, rel, { truncate: true }); void s; arm(key); }
      } else {
        await c.view.write(rel, Readable.from([]), { overwrite: false, size: 0 });
        if (mode === 2) { if (exclusive.size > 5000) exclusive.clear(); exclusive.set(key, xv); }
      }
      const e = await entryOf(c, rel);
      const w = new Writer().u32(S.OK).bool(true).opaque(fh(c, rel));
      postOp(w, c, rel, e);
      return wcc(w, c, c.rel, await tryEntry(c, c.rel)).build();
    },

    9: async (r, call) => { // MKDIR
      const c = await resolve(readFh(r), call, { need: 'write' });
      const name = nameArg(r); sattr(r);
      await dirOf(c, c.rel);
      const rel = join(c.rel, name);
      await c.view.mkdir(rel);
      const w = new Writer().u32(S.OK).bool(true).opaque(fh(c, rel));
      postOp(w, c, rel, await tryEntry(c, rel));
      return wcc(w, c, c.rel, await tryEntry(c, c.rel)).build();
    },

    10: async (r, call) => { await resolve(readFh(r), call, { need: 'write' }); throw new NfsErr(S.NOTSUPP); }, // SYMLINK
    11: async (r, call) => { await resolve(readFh(r), call, { need: 'write' }); throw new NfsErr(S.NOTSUPP); }, // MKNOD

    12: async (r, call) => { // REMOVE
      const c = await resolve(readFh(r), call, { need: 'write' });
      const name = nameArg(r);
      await dirOf(c, c.rel);
      const rel = join(c.rel, name);
      const e = await c.view.stat(rel);
      if (e.type === 'dir') throw new NfsErr(S.ISDIR);
      await dropUnder(c, rel);
      await c.view.remove(rel, {});
      return wcc(new Writer().u32(S.OK), c, c.rel, await tryEntry(c, c.rel)).build();
    },

    13: async (r, call) => { // RMDIR
      const c = await resolve(readFh(r), call, { need: 'write' });
      const name = nameArg(r);
      await dirOf(c, c.rel);
      const rel = join(c.rel, name);
      const e = await c.view.stat(rel);
      if (e.type !== 'dir') throw new NfsErr(S.NOTDIR);
      await c.view.remove(rel, { recursive: false });
      return wcc(new Writer().u32(S.OK), c, c.rel, await tryEntry(c, c.rel)).build();
    },

    14: async (r, call) => { // RENAME (même export seulement)
      const a = await resolve(readFh(r), call, { need: 'write' });
      const from = nameArg(r);
      const b = await resolve(readFh(r), call, { need: 'write' });
      const to = nameArg(r);
      if (a.idx !== b.idx) throw new NfsErr(S.INVAL);
      await dirOf(a, a.rel); await dirOf(b, b.rel);
      const src = join(a.rel, from); const dst = join(b.rel, to);
      const se = await a.view.stat(src);
      if (src !== dst) {
        await settleDir(a, src);
        let de = null;
        try { de = await a.view.stat(dst); } catch (e) { if (e?.code !== 'NOT_FOUND') throw e; }
        if (de) {
          if (de.type === 'dir' || se.type === 'dir') throw new NfsErr(de.type === 'dir' && se.type === 'dir' ? S.NOTEMPTY : (de.type === 'dir' ? S.ISDIR : S.NOTDIR));
          await dropUnder(a, dst);
          await a.view.remove(dst, {});
        }
        await a.view.rename(src, dst);
      }
      const w = wcc(new Writer().u32(S.OK), a, a.rel, await tryEntry(a, a.rel));
      return wcc(w, b, b.rel, await tryEntry(b, b.rel)).build();
    },

    15: async (r, call) => { await resolve(readFh(r), call, { need: 'write' }); throw new NfsErr(S.NOTSUPP); }, // LINK

    16: async (r, call) => listing(r, call, false),
    17: async (r, call) => listing(r, call, true),

    18: async (r, call) => { // FSSTAT : capacité non connue des pilotes → valeurs larges et constantes
      const c = await resolve(readFh(r), call);
      const big = 1n << 44n;
      return postOp(new Writer().u32(S.OK), c, c.rel, await tryEntry(c, c.rel)).u64(big).u64(big).u64(big).u64(1n << 32n).u64(1n << 32n).u64(1n << 32n).u32(0).build();
    },

    19: async (r, call) => { // FSINFO
      const c = await resolve(readFh(r), call);
      return postOp(new Writer().u32(S.OK), c, c.rel, await tryEntry(c, c.rel))
        .u32(RTMAX).u32(RTMAX).u32(4096).u32(RTMAX).u32(RTMAX).u32(4096).u32(32768).u64(maxFileBytes).u32(1).u32(0).u32(0).u32(0x08 | 0x10).build();
    },

    20: async (r, call) => { // PATHCONF
      const c = await resolve(readFh(r), call);
      return postOp(new Writer().u32(S.OK), c, c.rel, await tryEntry(c, c.rel)).u32(1).u32(255).bool(true).bool(true).bool(false).bool(true).build();
    },

    21: async (r, call) => { // COMMIT
      const c = await resolve(readFh(r), call, { need: 'write' });
      r.u64(); r.u32();
      await flushOne(skey(c.idx, c.rel));
      return wcc(new Writer().u32(S.OK), c, c.rel, await tryEntry(c, c.rel)).raw(verf).build();
    },
  };

  async function listing(r, call, plus) {
    const c = await resolve(readFh(r), call);
    const cookie = Number(r.u64()); r.fixed(8);
    let budget = r.u32();
    if (plus) budget = Math.min(budget, r.u32()); // dircount borne les noms, maxcount tout : on respecte le plus petit
    budget = Math.min(Math.max(budget, 0), RTMAX);
    const dir = await dirOf(c, c.rel);
    const list = (await c.view.listAll(c.rel)).filter((e) => validName(e.name)).sort(byName);
    const all = [{ name: '.', rel: c.rel, e: dir }, { name: '..', rel: parentOf(c.rel), e: rootEntry }, ...list.map((e) => ({ name: e.name, rel: join(c.rel, e.name), e }))];
    const head = postOp(new Writer().u32(S.OK), c, c.rel, dir).fixed(Buffer.alloc(8));
    const out = new Writer(); let used = 96; let eof = true; let sent = 0;
    for (let i = Math.max(0, cookie); i < all.length; i++) {
      const it = all[i];
      const nameLen = Buffer.byteLength(it.name);
      let cost = 4 + 8 + 4 + nameLen + ((4 - (nameLen % 4)) % 4) + 8;
      if (plus) cost += 4 + 84 + 4 + 4 + HANDLE_MAX;
      if (used + cost > budget) { eof = false; break; }
      used += cost; sent++;
      out.bool(true).u64(fileIdOf(c.name, it.rel)).str(it.name).u64(i + 1);
      if (plus) { postOp(out, c, it.rel, it.e); if (it.name === '..' && it.rel === c.rel) out.bool(false); else out.bool(true).opaque(fh(c, it.rel)); }
    }
    if (!sent && cookie < all.length) throw new NfsErr(S.TOOSMALL);
    return Buffer.concat([head.build(), out.build(), new Writer().bool(false).bool(eof).build()]);
  }

  function failBody(proc, status) {
    const w = new Writer().u32(status);
    const n = FAIL_BOOLS[FAIL[proc] ?? 'attr'];
    for (let i = 0; i < n; i++) w.bool(false);
    return w.build();
  }

  return {
    handles,
    /** Programme RPC NFS v3 pour une connexion d'IP `ip`. */
    program(ip) {
      return {
        versions: [3, 3],
        async call(proc, r, { cred }) {
          hooks.op?.();
          const fn = PROCS[proc];
          if (!fn) throw new RpcError(ACCEPT.PROC_UNAVAIL);
          try { return await fn(r, { ip, cred }); } catch (e) {
            if (e?.name === 'XdrError') throw e;
            if (e instanceof TooLargeError) return failBody(proc, S.FBIG);
            const st = statusOf(e);
            if (st === S.IO && !(e instanceof NfsErr)) log.warn?.({ code: typeof e?.code === 'string' ? e.code : 'IO' }, 'nfs op failed');
            return failBody(proc, st);
          }
        },
      };
    },
    /** Vide tous les tampons (arrêt, changement de politique). Les erreurs sont avalées : le verifier a déjà changé. */
    async flushAll() { for (const key of [...spools.keys()]) await flushOne(key).catch(() => {}); },
    async dropAll() { for (const key of [...spools.keys()]) await dropSpool(key); },
    pending: () => spools.size,
  };
}
