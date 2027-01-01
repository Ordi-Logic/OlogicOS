import { createWriteStream, createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, createHash, generateKeyPairSync, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import { lazyRequire } from '../connectors/lazy.js';
import { ed25519ToOpenssh } from '../vault/generators.js';

// ssh2 (lourd) n'est chargé qu'au premier usage réel (hôte SFTP démarré, clé SSH analysée) : accès synchrones via proxys paresseux.
const loadSsh2 = lazyRequire('ssh2');
const lazyView = (pick) => new Proxy({}, { get: (_, k) => pick(loadSsh2())[k] });
const utils = lazyView((m) => m.utils);
const SC = lazyView((m) => m.utils.sftp.STATUS_CODE);
const OM = lazyView((m) => m.utils.sftp.OPEN_MODE);

/**
 * Façade SSH/SFTP du cœur (permission `ssh:serve`) : `ctx.sshServer`. Le module fournit l'authentification et une vue de fichiers
 * (`vfs`), le cœur porte le protocole (ssh2). Seul le sous-système SFTP est accepté : shell, exec, pty, forwarding, agent sont refusés.
 * Les sockets viennent de `ctx.listeners.bindTcp` : ce service n'ouvre jamais de port.
 */

const MAX_HANDLES = 64;
const MAX_AUTH_TRIES = 6;
const MAX_PUBKEY_LEN = 16384;
const KEY_TYPES = new Set(['ssh-ed25519', 'ssh-rsa', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'sk-ssh-ed25519@openssh.com']);

// --- clés ------------------------------------------------------------------------------------------------------

/**
 * Clé d'hôte ed25519 au format OpenSSH (PEM privé) ; l'empreinte se déduit avec `fingerprint`. Ne pas utiliser `generateKeyPairSync` de ssh2 :
 * il retire les octets nuls en tête de la clé publique, donc une clé sur 256 est illisible (« Malformed OpenSSH private key »).
 */
export function generateHostKey() {
  const { privateKey } = generateKeyPairSync('ed25519');
  return ed25519ToOpenssh(privateKey.export({ format: 'jwk' }), '').privateKey;
}

/** Ligne `authorized_keys` (type base64 [commentaire]) → clé analysée, ou `null`. Refuse clés privées, RSA < 2048 bits, types inconnus. */
export function parsePublicKey(line) {
  const s = String(line ?? '').trim();
  if (!s || s.length > MAX_PUBKEY_LEN || /[\r\n\x00]/.test(s) || /PRIVATE KEY/i.test(s)) return null; // eslint-disable-line no-control-regex
  try {
    const k = utils.parseKey(s);
    if (!k || k instanceof Error || Array.isArray(k)) return null;
    if (k.isPrivateKey?.()) return null;
    if (!KEY_TYPES.has(k.type)) return null;
    const blob = k.getPublicSSH();
    if (k.type === 'ssh-rsa' && blob.length < 270) return null; // < 2048 bits
    return { type: k.type, blob, fingerprint: fingerprintOf(blob), comment: s.split(/\s+/).slice(2).join(' ').slice(0, 120), line: `${k.type} ${blob.toString('base64')}` };
  } catch { return null; }
}

const fingerprintOf = (blob) => `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`;

/** Empreinte SHA256 d'une clé d'hôte (PEM privé, phrase secrète facultative) ou d'une ligne de clé publique. `null` si illisible. */
export function fingerprint(keyOrLine, passphrase) {
  try {
    const k = utils.parseKey(String(keyOrLine), passphrase || undefined);
    if (!k || k instanceof Error || Array.isArray(k)) return null;
    return fingerprintOf(k.getPublicSSH());
  } catch { return null; }
}

/** Une clé présentée par le client (`blob`) figure-t-elle dans la liste de lignes autorisées ? Comparaison à temps constant. */
export function publicKeyMatches(lines, blob) {
  let ok = false;
  for (const l of lines ?? []) {
    const p = parsePublicKey(l);
    if (p && p.blob.length === blob.length && timingSafeEqual(p.blob, blob)) ok = true;
  }
  return ok;
}

// --- SFTP --------------------------------------------------------------------------------------------------------

const PERM = new Set(['READ_ONLY', 'ROOT', 'MOUNT_POINT', 'NO_MOUNT', 'DENIED', 'CROSS_MOUNT', 'PERMISSION_DENIED']);
function statusOf(e) {
  const c = e?.code;
  if (c === 'NOT_FOUND' || c === 'NOT_DIR' || c === 'ENOENT') return SC.NO_SUCH_FILE;
  if (PERM.has(c)) return SC.PERMISSION_DENIED;
  return SC.FAILURE; // jamais de message de pilote vers le client
}

const toMs = (d) => { const t = d ? new Date(d).getTime() : 0; return Number.isFinite(t) ? Math.floor(t / 1000) : 0; };
function attrsOf(e) {
  const dir = e.type === 'dir';
  const w = e.level === 'write';
  const mode = dir ? (w ? 0o040755 : 0o040555) : (w ? 0o100644 : 0o100444);
  const t = toMs(e.modifiedAt);
  return { mode, uid: 0, gid: 0, size: dir ? 4096 : Number(e.size ?? 0), atime: t, mtime: t };
}
function longname(e) {
  const a = attrsOf(e);
  const perm = (a.mode & 0o200) ? (e.type === 'dir' ? 'drwxr-xr-x' : '-rw-r--r--') : (e.type === 'dir' ? 'dr-xr-xr-x' : '-r--r--r--');
  const d = new Date((a.mtime || 0) * 1000);
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()];
  return `${perm} 1 owner group ${String(a.size).padStart(10)} ${mon} ${String(d.getUTCDate()).padStart(2)} ${String(d.getUTCFullYear())} ${e.name}`.replace(/[\r\n]/g, ' ');
}

/** Chemin client → chemin absolu normalisé, jamais au-dessus de `/`. */
function normalize(p) {
  const s = String(p ?? '');
  if (s.length > 4096) throw Object.assign(new Error('INVALID'), { code: 'INVALID' });
  const out = [];
  for (const seg of s.split('/')) { if (!seg || seg === '.') continue; if (seg === '..') out.pop(); else out.push(seg); }
  return `/${out.join('/')}`;
}

/** Lecteur séquentiel : une seule requête de pilote pour une lecture linéaire ; rouvre à la demande après un saut d'offset. */
function takeFrom(st, n) {
  return new Promise((resolve, reject) => {
    const s = st.stream; const out = []; let got = 0; let finished = false;
    const finish = (err) => { if (finished) return; finished = true; s.off('readable', pump); s.off('end', pump); s.off('error', fail); err ? reject(err) : resolve(Buffer.concat(out, got)); };
    const fail = (e) => finish(e);
    function pump() {
      let c;
      while (got < n && (c = s.read(n - got)) !== null) { out.push(c); got += c.length; }
      if (got >= n || st.ended) finish();
    }
    if (st.err) return finish(st.err);
    s.on('readable', pump); s.on('end', pump); s.on('error', fail);
    pump();
  });
}

function runSftp(sftp, { vfs, limits, hooks, onActivity, log }) {
  const handles = new Map();
  let seq = 0;
  const tmpDir = limits.tmpDir ?? os.tmpdir();
  const max = limits.maxFileBytes ?? 4 * 1024 ** 3;
  const newHandle = (state) => {
    if (handles.size >= MAX_HANDLES) return null;
    const id = Buffer.alloc(4); id.writeUInt32BE(++seq >>> 0);
    handles.set(id.toString('hex'), state);
    return id;
  };
  const get = (h) => (Buffer.isBuffer(h) && h.length === 4 ? handles.get(h.toString('hex')) : undefined);
  const drop = (h) => handles.delete(h.toString('hex'));
  const fail = (reqid, e) => sftp.status(reqid, statusOf(e), '');
  const ok = (reqid) => sftp.status(reqid, SC.OK);

  /** Chaque requête d'une session est exécutée via `guard` : erreurs inattendues → FAILURE générique, activité signalée. */
  const guard = (fn) => async (reqid, ...a) => {
    onActivity(); hooks.request?.();
    try { await fn(reqid, ...a); } catch (e) { try { fail(reqid, e); } catch { /* session fermée */ } }
  };
  // Par handle : requêtes sérialisées (READ/WRITE pipelinés par le client).
  const chain = (st, fn) => { st.q = (st.q ?? Promise.resolve()).then(fn, fn); return st.q; };

  async function closeState(st, { commit }) {
    if (st.type === 'r') { st.stream?.destroy(); return; }
    if (st.type === 'w') {
      try {
        await st.fh.close();
        if (commit && st.dirty) {
          const size = (await fs.stat(st.file)).size;
          await vfs.write(st.path, size === 0 ? Readable.from([]) : createReadStream(st.file), { overwrite: true, size });
        }
      } finally { await fs.rm(st.file, { force: true }).catch(() => {}); }
    }
  }
  const closeAll = async () => { for (const st of handles.values()) { try { await closeState(st, { commit: false }); } catch { /* nettoyage */ } } handles.clear(); };

  const openRead = async (st, start) => {
    st.stream?.destroy();
    st.ended = false; st.err = null;
    if (start >= st.size) { st.stream = Readable.from([]); st.ended = true; st.pos = start; return; }
    const { stream } = await vfs.read(st.path, start > 0 ? { range: { start, end: st.size - 1 } } : {});
    st.stream = stream; st.pos = start;
    stream.once('end', () => { st.ended = true; }); stream.on('error', (e) => { st.err = e; });
  };

  sftp.on('REALPATH', guard(async (reqid, p) => {
    const n = normalize(p);
    sftp.name(reqid, [{ filename: n, longname: n, attrs: {} }]);
  }));
  const stat = guard(async (reqid, p) => { const e = await vfs.stat(normalize(p)); sftp.attrs(reqid, attrsOf(e)); });
  sftp.on('STAT', stat); sftp.on('LSTAT', stat);
  sftp.on('FSTAT', guard(async (reqid, h) => {
    const st = get(h); if (!st) return sftp.status(reqid, SC.FAILURE);
    const e = await vfs.stat(st.path);
    sftp.attrs(reqid, attrsOf(st.type === 'w' ? { ...e, size: (await st.fh.stat()).size } : e));
  }));
  // Attributs (chmod/utimes/chown) : sans objet sur ces sources, acceptés sans effet (les clients courants les émettent après un envoi).
  sftp.on('SETSTAT', guard(async (reqid) => ok(reqid)));
  sftp.on('FSETSTAT', guard(async (reqid) => ok(reqid)));
  sftp.on('READLINK', guard(async (reqid) => sftp.status(reqid, SC.OP_UNSUPPORTED)));
  sftp.on('SYMLINK', guard(async (reqid) => sftp.status(reqid, SC.OP_UNSUPPORTED)));

  sftp.on('OPENDIR', guard(async (reqid, p) => {
    const dir = normalize(p);
    const e = await vfs.stat(dir);
    if (e.type !== 'dir') return sftp.status(reqid, SC.FAILURE);
    const h = newHandle({ type: 'd', path: dir, entries: null, i: 0 });
    if (!h) return sftp.status(reqid, SC.FAILURE);
    sftp.handle(reqid, h);
  }));
  sftp.on('READDIR', guard(async (reqid, h) => {
    const st = get(h); if (!st || st.type !== 'd') return sftp.status(reqid, SC.FAILURE);
    st.entries ??= [{ name: '.', type: 'dir', level: 'read' }, { name: '..', type: 'dir', level: 'read' }, ...await vfs.list(st.path)];
    if (st.i >= st.entries.length) return sftp.status(reqid, SC.EOF);
    const page = st.entries.slice(st.i, st.i + 100); st.i += page.length;
    sftp.name(reqid, page.map((e) => ({ filename: e.name, longname: longname(e), attrs: attrsOf(e) })));
  }));

  sftp.on('OPEN', guard(async (reqid, filename, flags) => {
    const p = normalize(filename);
    const wantsWrite = !!(flags & (OM.WRITE | OM.APPEND | OM.CREAT | OM.TRUNC));
    let existing = null;
    try { existing = await vfs.stat(p); } catch (e) { if (statusOf(e) !== SC.NO_SUCH_FILE) throw e; }
    if (existing?.type === 'dir') return sftp.status(reqid, SC.FAILURE);
    if (!wantsWrite) {
      if (!existing) return sftp.status(reqid, SC.NO_SUCH_FILE);
      const st = { type: 'r', path: p, size: Number(existing.size ?? 0), stream: null, pos: 0, ended: false, err: null };
      const h = newHandle(st); if (!h) return sftp.status(reqid, SC.FAILURE);
      return sftp.handle(reqid, h);
    }
    if (!existing && !(flags & OM.CREAT)) return sftp.status(reqid, SC.NO_SUCH_FILE);
    if (existing && (flags & OM.EXCL) && (flags & OM.CREAT)) return sftp.status(reqid, SC.FAILURE);
    await vfs.checkWrite(p); // refuse tôt : racine, point de montage, lecture seule
    // Écriture : fichier temporaire 0600 borné, envoyé au pilote à la fermeture (comme FTP/SMB).
    const file = path.join(tmpDir, `olo-sftp-${randomBytes(8).toString('hex')}`);
    const fh = await fs.open(file, 'wx', 0o600);
    const st = { type: 'w', path: p, file, fh, dirty: !existing || !!(flags & OM.TRUNC) };
    try {
      if (existing && !(flags & OM.TRUNC) && Number(existing.size) > 0) {
        if (Number(existing.size) > max) throw Object.assign(new Error('TOO_LARGE'), { code: 'TOO_LARGE' });
        const { stream } = await vfs.read(p, {});
        const out = createWriteStream(null, { fd: fh.fd, autoClose: false, start: 0 });
        await new Promise((res, rej) => { stream.on('error', rej); out.on('error', rej); out.on('finish', res); stream.pipe(out); });
      }
    } catch (e) { await fh.close().catch(() => {}); await fs.rm(file, { force: true }).catch(() => {}); throw e; }
    const h = newHandle(st);
    if (!h) { await closeState(st, { commit: false }); return sftp.status(reqid, SC.FAILURE); }
    sftp.handle(reqid, h);
  }));

  sftp.on('READ', (reqid, h, offset, length) => {
    onActivity();
    const st = get(h);
    if (!st || st.type !== 'r') return sftp.status(reqid, SC.FAILURE);
    chain(st, async () => {
      try {
        const n = Math.min(Math.max(Number(length) || 0, 0), 256 * 1024);
        if (offset >= st.size) return sftp.status(reqid, SC.EOF);
        if (!st.stream || st.pos !== offset) await openRead(st, offset);
        const buf = await takeFrom(st, n);
        if (buf.length === 0) return sftp.status(reqid, SC.EOF);
        st.pos += buf.length; hooks.read?.(buf.length);
        sftp.data(reqid, buf);
      } catch (e) { st.stream?.destroy(); st.stream = null; fail(reqid, e); }
    });
  });
  sftp.on('WRITE', (reqid, h, offset, data) => {
    onActivity();
    const st = get(h);
    if (!st || st.type !== 'w') return sftp.status(reqid, SC.FAILURE);
    chain(st, async () => {
      try {
        if (st.failed) return sftp.status(reqid, SC.FAILURE);
        if (offset + data.length > max) { st.failed = true; return sftp.status(reqid, SC.FAILURE); }
        await st.fh.write(data, 0, data.length, offset);
        st.dirty = true; hooks.write?.(data.length);
        ok(reqid);
      } catch (e) { st.failed = true; fail(reqid, e); }
    });
  });
  sftp.on('CLOSE', (reqid, h) => {
    onActivity();
    const st = get(h);
    if (!st) return sftp.status(reqid, SC.FAILURE);
    drop(h);
    chain(st, async () => {
      try {
        // Une écriture refusée (taille, disque) invalide tout le fichier : rien n'est envoyé au pilote.
        await closeState(st, { commit: !st.failed });
        if (st.failed) return sftp.status(reqid, SC.FAILURE);
        ok(reqid);
      } catch (e) { log?.debug?.('sftp close failed'); fail(reqid, e); }
    });
  });

  sftp.on('REMOVE', guard(async (reqid, p) => { await vfs.remove(normalize(p)); ok(reqid); }));
  sftp.on('RMDIR', guard(async (reqid, p) => { await vfs.rmdir(normalize(p)); ok(reqid); }));
  sftp.on('MKDIR', guard(async (reqid, p) => { await vfs.mkdir(normalize(p)); ok(reqid); }));
  sftp.on('RENAME', guard(async (reqid, a, b) => { await vfs.rename(normalize(a), normalize(b)); ok(reqid); }));

  return { closeAll };
}

// --- serveur -------------------------------------------------------------------------------------------------------

/**
 * @param {object} o
 * @param {(string|{ key: string, passphrase?: string })[]} o.hostKeys  clés d'hôte privées (PEM)
 * @param {string} [o.ident]
 * @param {(a: { username: string, method: 'password'|'publickey', password?: string, key?: { type: string, blob: Buffer }, probe?: boolean, verified?: boolean, clientIp: string }) => Promise<any>} o.authenticate
 *   → identité (objet non nul) ou null. Pour `publickey` : `probe: true` = le client demande si la clé est acceptable (aucune trace, aucun verrou) ;
 *   sinon `verified` indique si la signature est valide (à journaliser comme échec si faux).
 * @param {(principal: any) => object} o.vfs  vue de fichiers : stat, list, read, write, mkdir, rmdir, remove, rename, checkWrite
 * @param {{ idleMs?: number, maxFileBytes?: number, tmpDir?: string }} [o.limits]
 * @param {{ read?: Function, write?: Function, request?: Function }} [o.hooks]
 */
export function createSshServer({ hostKeys, ident = 'OlogicOS-SFTP', authenticate, vfs, limits = {}, hooks = {}, log = null }) {
  if (!Array.isArray(hostKeys) || !hostKeys.length) throw new Error('hostKeys');
  const server = new (loadSsh2().Server)({ hostKeys, ident: `SSH-2.0-${ident}`, algorithms: undefined });
  const live = new Set();

  server.on('connection', (client, info) => {
    const clientIp = String(info?.ip ?? '').replace(/^::ffff:/i, '');
    let principal = null; let tries = 0; let sftpRun = null; let last = Date.now();
    const touch = () => { last = Date.now(); };
    const idle = limits.idleMs ? setInterval(() => { if (Date.now() - last > limits.idleMs) client.end(); }, Math.min(limits.idleMs, 15_000)) : null;
    idle?.unref?.();
    live.add(client);
    client.on('error', () => {});
    client.on('close', () => { live.delete(client); if (idle) clearInterval(idle); sftpRun?.closeAll().catch(() => {}); });

    client.on('authentication', async (actx) => {
      try {
        if (actx.method === 'none') return actx.reject(['password', 'publickey']);
        if (tries >= MAX_AUTH_TRIES) { client.end(); return actx.reject(); }
        const username = String(actx.username ?? '').slice(0, 256);
        if (actx.method === 'password') {
          tries++;
          const p = await authenticate({ username, method: 'password', password: String(actx.password ?? ''), clientIp });
          if (p) { principal = p; return actx.accept(); }
          return actx.reject(['password', 'publickey']);
        }
        if (actx.method === 'publickey') {
          const key = { type: actx.key?.algo, blob: Buffer.from(actx.key?.data ?? []) };
          if (!actx.signature) { // sondage : « cette clé est-elle acceptable ? » sans effet sur les verrous
            const p = await authenticate({ username, method: 'publickey', key, probe: true, clientIp });
            return p ? actx.accept() : actx.reject(['password', 'publickey']);
          }
          tries++;
          let verified = false;
          try { const pk = utils.parseKey(key.blob); verified = !!pk && !(pk instanceof Error) && pk.verify(actx.blob, actx.signature, actx.hashAlgo) === true; } catch { verified = false; }
          const p = await authenticate({ username, method: 'publickey', key, probe: false, verified, clientIp });
          if (p && verified) { principal = p; return actx.accept(); }
          return actx.reject(['password', 'publickey']);
        }
        return actx.reject(['password', 'publickey']); // keyboard-interactive, hostbased : refusés
      } catch { try { actx.reject(['password', 'publickey']); } catch { /* fermé */ } }
    });

    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept();
        session.on('sftp', (acceptSftp, rejectSftp) => {
          // Un seul sous-système par connexion : la demande suivante est refusée, jamais laissée sans réponse.
          if (!principal || sftpRun) return rejectSftp?.();
          const sftp = acceptSftp();
          sftpRun = runSftp(sftp, { vfs: vfs(principal), limits, hooks, onActivity: touch, log });
        });
        for (const ev of ['shell', 'exec', 'pty', 'x11', 'env', 'subsystem', 'signal', 'auth-agent', 'window-change']) {
          if (ev === 'sftp') continue;
          session.on(ev, (acc, rej) => { if (typeof rej === 'function') rej(); });
        }
      });
      client.on('tcpip', (_a, rej) => rej());
      client.on('openssh.streamlocal', (_a, rej) => rej());
      client.on('request', (_a, rej) => { if (typeof rej === 'function') rej(); });
    });
  });

  return {
    /** Confie un socket TCP déjà accepté par le cœur (`ctx.listeners.bindTcp`). */
    handle(socket) { server.injectSocket(socket); },
    closeAll() { for (const c of live) try { c.end(); } catch { /* ignoré */ } live.clear(); },
  };
}

export function createSshServerService() {
  return {
    forModule() {
      return { create: (o) => createSshServer(o), generateHostKey, fingerprint, parsePublicKey, publicKeyMatches };
    },
  };
}
