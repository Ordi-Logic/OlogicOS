import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { CMD, ST, FLAG, DIALECT, statusOfStorage, filetime, align8, slice } from './wire.js';
import { aesCmac, hmacSha256, smb3Kdf, utf16 } from './crypto.js';
import { FLAGS as NTLM, findNtlm, messageType, buildChallenge, parseAuthenticate, isAnonymous, verifyAuthenticate } from './ntlm.js';
import { negTokenInit, negTokenResp, isWrapped } from './spnego.js';
import { SmbError, splitPath, patternToRegExp, joinRel, lookup, createSpool, readAllOf } from './vfs.js';
import { fileInfo, fsInfo, packEntries, DIR_CLASSES } from './fileinfo.js';
import { handleRpc } from './srvsvc.js';

const MAX_IO = 1024 * 1024;
const SUPPORTED = [DIALECT.SMB302, DIALECT.SMB300, DIALECT.SMB210, DIALECT.SMB202];
const ALL_F = Buffer.alloc(16, 0xff);
const WRITE_BITS = 0x2 | 0x4 | 0x10000 | 0x40000000 | 0x10000000 | 0x40000 | 0x80000 | 0x40; // données, ajout, DELETE, GENERIC_WRITE/ALL, WRITE_DAC/OWNER, DELETE_CHILD
const ERROR_BODY = Buffer.from([9, 0, 0, 0, 0, 0, 0, 0, 0]);

const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };

/**
 * Une connexion SMB2/3 sur un socket TCP. Les requêtes sont traitées une à une (ordre garanti, pas de course entre
 * fichiers ouverts) ; les chemins sont résolus sur les points de montage fournis par `opts.mounts(principal)`.
 *
 * opts : {
 *   serverName, domain, guid(16),
 *   shares?: () => [{ name, comment, authMode, signing, accounts, mounts, canAttempt, onAuth, hooks }]  (plusieurs partages sur un port ;
 *     sinon un partage unique construit depuis les champs historiques ci-dessous),
 *   shareName, authMode: 'guest'|'users', signing: 'required'|'enabled',
 *   accounts: { hashOf(user) -> Promise<Buffer|null> }, mounts(principal) -> Promise<[{ name, level: 'read'|'write', open() }]>,
 *   limits: { maxFrame, maxOpens, maxSessions, maxFileBytes, idleMs }, tmpDir, clientIp, log,
 *   hooks: { auth({ ok, user, guest }), read(n), write(n), request(cmd) , canAttempt(user) }
 * }
 */
export function handleConnection(socket, opts) {
  const L = { maxFrame: MAX_IO + 65536, maxOpens: 2048, maxSessions: 16, maxFileBytes: 4 * 2 ** 30, idleMs: 15 * 60_000, ...opts.limits };
  const hooks = opts.hooks ?? {};
  const single = [{
    name: opts.shareName, comment: '', authMode: opts.authMode, signing: opts.signing, accounts: opts.accounts, mounts: opts.mounts,
    canAttempt: hooks.canAttempt, onAuth: hooks.auth, hooks,
  }];
  const sharesOf = opts.shares ?? (() => single);
  // Signature exigée au niveau de la négociation : un client ne signe que si le serveur l'annonce, et un invité ne sait pas signer.
  // Elle n'est donc annoncée (et imposée) que si aucun partage public n'est servi sur ce port et qu'au moins un partage à comptes l'exige.
  const allSigned = () => { const l = sharesOf(); return l.length > 0 && l.every((x) => x.authMode === 'users') && l.some((x) => x.signing === 'required'); };
  const hooksOf = (tree) => tree?.share?.hooks ?? hooks;
  const sessions = new Map(); let nextSession = 1;
  let dialect = 0; let negotiated = false; let nextFile = 1; let closed = false;
  let chain = Promise.resolve(); let inBytes = 0; let buffered = Buffer.alloc(0);

  socket.setNoDelay(true);
  socket.setTimeout(L.idleMs, () => socket.destroy());
  const kill = () => { closed = true; socket.destroy(); };

  // ---- signature -----------------------------------------------------------------------------------------------
  const sigOf = (session, msg) => {
    const copy = Buffer.from(msg); copy.fill(0, 48, 64);
    return (dialect >= DIALECT.SMB300 ? aesCmac(session.signKey, copy) : hmacSha256(session.signKey, copy).subarray(0, 16));
  };

  // ---- construction des réponses --------------------------------------------------------------------------------
  function respond(req, status, body, extra = {}) {
    const h = Buffer.alloc(64);
    h.writeUInt32LE(0x424d53fe, 0); h.writeUInt16LE(64, 4); h.writeUInt16LE(req.creditCharge, 6);
    h.writeUInt32LE(status >>> 0, 8); h.writeUInt16LE(req.command, 12);
    h.writeUInt16LE(Math.max(1, Math.min(req.credits || 1, 256)), 14);
    h.writeUInt32LE(FLAG.RESPONSE | (req.flags & FLAG.RELATED), 16);
    h.writeBigUInt64LE(req.messageId, 24);
    h.writeUInt32LE(extra.treeId ?? req.treeId, 36);
    h.writeBigUInt64LE(extra.sessionId ?? req.sessionId, 40);
    return { head: h, body: body && body.length ? body : ERROR_BODY, status, sign: extra.sign };
  }
  const ok = (req, body, extra) => respond(req, ST.OK, body, extra);
  const fail = (req, status) => respond(req, status, ERROR_BODY);

  function finalize(parts, req) { // assemble une réponse signée si la session l'exige
    const msg = Buffer.concat([parts.head, parts.body]);
    const session = sessions.get(req.sessionId);
    const must = parts.sign ?? (session?.signKey && !session.guest && (req.flags & FLAG.SIGNED || session.requireSign) && req.command !== CMD.NEGOTIATE);
    if (must && session?.signKey) {
      msg.writeUInt32LE(msg.readUInt32LE(16) | FLAG.SIGNED, 16);
      sigOf(session, msg).copy(msg, 48);
    }
    return msg;
  }

  async function send(buf) {
    if (closed || socket.destroyed) return;
    const frame = Buffer.concat([Buffer.from([0, (buf.length >> 16) & 255, (buf.length >> 8) & 255, buf.length & 255]), buf]);
    if (!socket.write(frame)) await new Promise((r) => { const done = () => { socket.off('drain', done); socket.off('close', done); r(); }; socket.once('drain', done); socket.once('close', done); });
  }

  // ---- négociation ------------------------------------------------------------------------------------------------
  const negotiateBody = (dial, withToken) => {
    const token = withToken ? negTokenInit() : Buffer.alloc(0);
    const b = Buffer.alloc(64);
    b.writeUInt16LE(65, 0);
    b.writeUInt16LE(0x1 | (allSigned() ? 0x2 : 0), 2);
    b.writeUInt16LE(dial, 4);
    opts.guid.copy(b, 8);
    b.writeUInt32LE(0x4, 24); // LARGE_MTU
    b.writeUInt32LE(MAX_IO, 28); b.writeUInt32LE(MAX_IO, 32); b.writeUInt32LE(MAX_IO, 36);
    b.writeBigUInt64LE(filetime(new Date()), 40); b.writeBigUInt64LE(filetime(new Date(Date.now() - process.uptime() * 1000)), 48);
    b.writeUInt16LE(128, 56); b.writeUInt16LE(token.length, 58);
    return Buffer.concat([b, token]);
  };

  function smb1Negotiate(frame) {
    // Négociation SMB1 « multi-protocole » : on ne parle que SMB2, on invite le client à renégocier en SMB2.
    const text = frame.subarray(35).toString('latin1');
    const names = text.split('\u0002').map((s) => s.replace(/\0.*$/s, '')).filter(Boolean);
    const dial = names.includes('SMB 2.???') ? DIALECT.WILDCARD : names.includes('SMB 2.002') ? DIALECT.SMB202 : 0;
    if (!dial) return kill();
    const req = { command: CMD.NEGOTIATE, creditCharge: 0, credits: 1, flags: 0, messageId: 0n, treeId: 0, sessionId: 0n };
    return send(finalize(ok(req, negotiateBody(dial, true)), req));
  }

  async function negotiate(req, msg) {
    const b = slice(msg, 64, 36);
    const count = b.readUInt16LE(2);
    if (count === 0 || count > 64) return fail(req, ST.INVALID_PARAMETER);
    const offered = []; for (let i = 0; i < count; i++) offered.push(slice(msg, 100 + i * 2, 2).readUInt16LE(0));
    const pick = SUPPORTED.find((d) => offered.includes(d));
    if (!pick) return fail(req, ST.NOT_SUPPORTED);
    dialect = pick; negotiated = true;
    return ok(req, negotiateBody(pick, true));
  }

  // ---- session --------------------------------------------------------------------------------------------------------
  async function sessionSetup(req, msg) {
    if (!negotiated) return fail(req, ST.INVALID_PARAMETER);
    const b = slice(msg, 64, 24);
    const secLen = b.readUInt16LE(14);
    const secBuf = slice(msg, b.readUInt16LE(12), secLen);
    const tok = findNtlm(secBuf);
    const wrapped = isWrapped(secBuf);
    const type = messageType(tok);
    const reply = (status, token, sessionId, flags = 0, state = 0) => {
      const sec = wrapped ? negTokenResp({ state, token, mech: state === 1 }) : (token ?? Buffer.alloc(0));
      const body = Buffer.alloc(8); body.writeUInt16LE(9, 0); body.writeUInt16LE(flags, 2); body.writeUInt16LE(72, 4); body.writeUInt16LE(sec.length, 6);
      return respond(req, status, Buffer.concat([body, sec]), { sessionId });
    };
    if (type === 1) {
      if (sessions.size >= L.maxSessions) return fail(req, ST.TOO_MANY_SESSIONS);
      const id = BigInt(nextSession++) * 0x10001n + BigInt(randomBytes(2).readUInt16LE(0));
      const { challenge, token } = buildChallenge({ serverName: opts.serverName, domain: opts.domain });
      sessions.set(id, { id, state: 'setup', challenge, trees: new Map(), signKey: null, principal: null, guest: false, requireSign: false });
      return reply(ST.MORE_PROCESSING, token, id, 0, 1);
    }
    const session = sessions.get(req.sessionId);
    if (type !== 3 || !session || session.state !== 'setup') return fail(req, ST.INVALID_PARAMETER);
    let a;
    try { a = parseAuthenticate(tok); } catch { sessions.delete(req.sessionId); return fail(req, ST.LOGON_FAILURE); }
    const denied = () => { sessions.delete(session.id); return respond(req, ST.LOGON_FAILURE, ERROR_BODY, { sessionId: session.id }); };
    const shares = sharesOf();
    const userShares = shares.filter((x) => x.authMode === 'users');
    const guestShares = shares.filter((x) => x.authMode === 'guest');
    const guestIn = () => {
      if (!guestShares.length) return denied();
      session.state = 'valid'; session.guest = true; session.principal = { user: null, guest: true };
      for (const g of guestShares) g.onAuth?.({ ok: true, user: null, guest: true });
      return reply(ST.OK, null, session.id, 0x1, 0);
    };
    if (isAnonymous(a) || !a.user || a.nt.length < 40) {
      for (const u of userShares) u.onAuth?.({ ok: false, user: null });
      return guestIn(); // anonyme : seuls les partages publics ; sans partage public, refus
    }
    // NTLMv2 : le partage n'est connu qu'à la connexion d'arbre — on vérifie le compte dans chaque partage à comptes qui le connaît.
    const verified = new Set(); const known = []; let key = null;
    for (const u of userShares) {
      if (u.canAttempt && !(await u.canAttempt(a.user))) { u.onAuth?.({ ok: false, user: a.user, locked: true }); known.push(u); continue; }
      const hash = await u.accounts.hashOf(a.user).catch(() => null);
      if (!hash) continue;
      known.push(u);
      const k = verifyAuthenticate(a, { hash, challenge: session.challenge });
      if (k) { verified.add(u); key ??= k; u.onAuth?.({ ok: true, user: a.user, guest: false }); } else u.onAuth?.({ ok: false, user: a.user });
    }
    if (!known.length && userShares.length) verifyAuthenticate(a, { hash: Buffer.alloc(16), challenge: session.challenge }); // même coût qu'un compte connu
    if (!verified.size) {
      if (known.length) return denied(); // compte connu, mauvais mot de passe (ou verrouillé) : jamais de repli invité
      for (const u of userShares) u.onAuth?.({ ok: false, user: a.user });
      return guestIn(); // utilisateur inconnu : accès invité si un partage public existe
    }
    session.state = 'valid'; session.principal = { user: a.user, guest: false }; session.verified = verified;
    session.requireSign = allSigned();
    session.signKey = dialect >= DIALECT.SMB300 ? smb3Kdf(key, Buffer.from('SMB2AESCMAC\0'), Buffer.from('SmbSign\0')) : key;
    const out = reply(ST.OK, null, session.id, 0, 0);
    out.sign = true; // la réponse finale d'authentification est déjà signée
    return out;
  }

  const sessionOf = (req) => { const s = sessions.get(req.sessionId); return s && s.state === 'valid' ? s : null; };

  // ---- arbres ----------------------------------------------------------------------------------------------------------
  async function treeConnect(req, msg, session) {
    const b = slice(msg, 64, 8);
    const path = slice(msg, b.readUInt16LE(4), b.readUInt16LE(6)).toString('utf16le');
    const share = path.split('\\').filter(Boolean).at(-1)?.toLowerCase() ?? '';
    const id = (Math.floor(Math.random() * 0x7fffffff) + 1) >>> 0;
    const body = Buffer.alloc(16); body.writeUInt16LE(16, 0);
    if (share === 'ipc$') {
      body[2] = 2; body.writeUInt32LE(0x001f01ff, 12);
      session.trees.set(id, { id, kind: 'ipc', opens: new Map() });
    } else {
      const sh = sharesOf().find((x) => String(x.name).toLowerCase() === share);
      if (!sh) return fail(req, ST.BAD_NETWORK_NAME);
      if (sh.authMode === 'users' && (session.guest || !session.verified?.has(sh))) return fail(req, ST.ACCESS_DENIED);
      const principal = sh.authMode === 'users' ? session.principal : { user: null, guest: true };
      const mounts = await sh.mounts(principal);
      const writable = mounts.some((m) => m.level === 'write');
      body[2] = 1; body.writeUInt32LE(writable ? 0x001f01ff : 0x001200a9, 12);
      session.trees.set(id, { id, kind: 'disk', share: sh, root: mounts.find((m) => m.name === '') ?? null, mounts: new Map(mounts.filter((m) => m.name !== '').map((m) => [m.name.toLowerCase(), m])) });
    }
    return ok(req, body, { treeId: id });
  }

  // ---- ouvertures --------------------------------------------------------------------------------------------------------
  const openKey = (fid) => Number(fid.readBigUInt64LE(0));
  const fileIdOf = (n) => { const b = Buffer.alloc(16); b.writeBigUInt64LE(BigInt(n), 0); b.writeBigUInt64LE(BigInt(n), 8); return b; };
  const fidOf = (msg, off, ctx) => { const f = slice(msg, off, 16); return f.equals(ALL_F) ? (ctx.lastFile ? fileIdOf(ctx.lastFile) : null) : f; };

  const entryView = (o) => ({ name: o.name, dir: o.isDir, size: o.spool?.loaded ? o.spool.size : (o.size ?? 0), mtime: o.mtime, id: o.id });

  async function create(req, msg, session, ctx) {
    const tree = session.trees.get(req.treeId);
    if (!tree) return fail(req, ST.NETWORK_NAME_DELETED);
    if (tree.kind === 'ipc') {
      const b = slice(msg, 64, 56);
      const pipe = slice(msg, b.readUInt16LE(44), b.readUInt16LE(46)).toString('utf16le').replace(/^\\+/, '').replace(/^pipe\\/i, '').toLowerCase();
      if (pipe !== 'srvsvc') return fail(req, ST.OBJECT_NAME_NOT_FOUND);
      const id = nextFile++;
      tree.opens.set(id, { id, tree, pipe: { bound: false, out: [] }, isDir: false, name: 'srvsvc' });
      const out = Buffer.alloc(88); out.writeUInt16LE(89, 0); out.writeUInt32LE(1, 4); out.writeUInt32LE(0x80, 56);
      fileIdOf(id).copy(out, 64);
      ctx.lastFile = id;
      return ok(req, Buffer.concat([out, Buffer.alloc(1)]));
    }
    if (tree.kind !== 'disk') return fail(req, ST.OBJECT_NAME_NOT_FOUND);
    if (tree.opens === undefined) tree.opens = new Map();
    if (countOpens() >= L.maxOpens) return fail(req, ST.TOO_MANY_OPENED_FILES);
    const b = slice(msg, 64, 56);
    const desired = b.readUInt32LE(24); const disp = b.readUInt32LE(36); const options = b.readUInt32LE(40);
    const name = slice(msg, b.readUInt16LE(44), b.readUInt16LE(46)).toString('utf16le');
    const segs = splitPath(name);
    const wantsWrite = (desired & WRITE_BITS) !== 0 || (options & 0x1000) !== 0;
    const truncating = disp === 0 || disp === 4 || disp === 5;
    const creating = disp === 0 || disp === 2 || disp === 3 || disp === 5;
    const maxAllowed = (desired & 0x02000000) !== 0;
    const wantDir = (options & 0x1) !== 0; const wantFile = (options & 0x40) !== 0;

    const id = nextFile++;
    const base = { id, tree, isDir: true, name: segs.at(-1) ?? '', size: 0, mtime: null, fullName: segs.join('\\'), level: 'read', rel: '', mount: null, spool: null, deleteOnClose: false, writable: false, enumerated: null };
    let action = 1;
    // Racine du partage : montage au nom vide s'il existe (les autres montages s'y superposent), sinon liste virtuelle des montages.
    const sub = segs.length ? tree.mounts.get(segs[0].toLowerCase()) : undefined;
    const mount = sub ?? tree.root;
    if (!sub && !tree.root && segs.length === 0) { // racine virtuelle : liste des montages
      if (wantFile) return fail(req, ST.FILE_IS_A_DIRECTORY);
      if (disp === 2) return fail(req, ST.OBJECT_NAME_COLLISION);
      if (wantsWrite || truncating) return fail(req, ST.ACCESS_DENIED);
      base.isRoot = true; base.mtime = new Date();
    } else {
      if (!mount) return fail(req, segs.length === 1 && !creating ? ST.OBJECT_NAME_NOT_FOUND : (creating && segs.length === 1 ? ST.ACCESS_DENIED : ST.OBJECT_PATH_NOT_FOUND));
      base.mount = mount; base.level = mount.level; base.name = segs.at(-1) ?? '';
      const h = await mount.open();
      base.handle = h;
      const rest = sub ? segs.slice(1) : segs;
      if (rest.length === 0) { // racine d'un point de montage (ou du partage si la racine est montée)
        if (wantFile) return fail(req, ST.FILE_IS_A_DIRECTORY);
        if (disp === 2) return fail(req, ST.OBJECT_NAME_COLLISION);
        if (truncating) return fail(req, ST.ACCESS_DENIED);
        base.rel = ''; base.mtime = new Date(); base.name = mount.name; base.atShareRoot = !sub;
        if (wantsWrite && mount.level !== 'write' && (desired & (0x2 | 0x4 | 0x10000 | 0x40000000 | 0x10000000)) !== 0) return fail(req, ST.ACCESS_DENIED);
      } else {
        const found = await lookup(h, rest);
        const canWrite = mount.level === 'write';
        if (found.entry) {
          const e = found.entry;
          if (disp === 2) return fail(req, ST.OBJECT_NAME_COLLISION);
          if (e.type === 'dir' && wantFile) return fail(req, ST.FILE_IS_A_DIRECTORY);
          if (e.type !== 'dir' && wantDir) return fail(req, ST.NOT_A_DIRECTORY);
          if ((wantsWrite || (truncating && e.type !== 'dir')) && !canWrite) return fail(req, ST.ACCESS_DENIED);
          base.rel = joinRel(found.segs); base.name = found.segs.at(-1); base.isDir = e.type === 'dir'; base.size = e.size ?? 0; base.mtime = e.modifiedAt; base.writable = canWrite && (wantsWrite || maxAllowed || truncating);
          if (!base.isDir && truncating) { base.spool = createSpool({ tmpDir: opts.tmpDir, maxBytes: L.maxFileBytes }); await base.spool.reset(); action = disp === 0 ? 0 : 3; base.size = 0; }
        } else {
          if (!creating) return fail(req, ST.OBJECT_NAME_NOT_FOUND);
          if (!canWrite) return fail(req, ST.ACCESS_DENIED);
          const rel = joinRel([...found.parent, found.leaf]);
          if (wantDir) { await h.mkdir(rel); base.isDir = true; } else { await h.write(rel, Readable.from([]), { size: 0 }); base.isDir = false; }
          base.rel = rel; base.name = found.leaf; base.writable = canWrite; base.mtime = new Date(); action = 2;
        }
        if (options & 0x1000) base.deleteOnClose = true;
      }
    }
    if (!base.isDir && base.writable && !base.spool) base.spool = createSpool({ tmpDir: opts.tmpDir, maxBytes: L.maxFileBytes });
    tree.opens.set(id, base);
    ctx.lastFile = id;
    const e = entryView(base);
    const out = Buffer.alloc(89); out.writeUInt16LE(89, 0); out[2] = 0; out.writeUInt32LE(action, 4);
    const t = filetime(e.mtime ?? new Date(0)); for (let i = 0; i < 4; i++) out.writeBigUInt64LE(t, 8 + i * 8);
    out.writeBigUInt64LE(e.dir ? 0n : BigInt(Math.ceil(e.size / 4096) * 4096), 40); out.writeBigUInt64LE(e.dir ? 0n : BigInt(e.size), 48);
    out.writeUInt32LE(e.dir ? 0x10 : 0x80, 56);
    fileIdOf(id).copy(out, 64);
    return ok(req, out);
  }

  const countOpens = () => { let n = 0; for (const s of sessions.values()) for (const t of s.trees.values()) n += t.opens?.size ?? 0; return n; };
  const findOpen = (session, req, fid) => { if (!fid) return null; const t = session.trees.get(req.treeId); return t?.opens?.get(openKey(fid)) ?? null; };

  async function close(req, msg, session, ctx) {
    const fid = fidOf(msg, 72, ctx);
    const o = findOpen(session, req, fid);
    if (!o) return fail(req, ST.FILE_CLOSED);
    const tree = session.trees.get(req.treeId);
    tree.opens.delete(openKey(fid));
    try { await finishOpen(o); } finally { await o.spool?.dispose(); }
    const postquery = slice(msg, 64, 24).readUInt16LE(2) & 1;
    const out = Buffer.alloc(60); out.writeUInt16LE(60, 0); out.writeUInt16LE(postquery, 2);
    if (postquery) { const e = entryView(o); const t = filetime(e.mtime ?? new Date(0)); for (let i = 0; i < 4; i++) out.writeBigUInt64LE(t, 8 + i * 8); out.writeBigUInt64LE(BigInt(e.dir ? 0 : e.size), 48); out.writeUInt32LE(e.dir ? 0x10 : 0x80, 56); }
    return ok(req, out);
  }

  /** Envoie le contenu écrit, puis applique la suppression à la fermeture. */
  async function finishOpen(o) {
    if (o.spool?.dirty && !o.deleteOnClose) await o.spool.flush(o.handle, o.rel);
    if (o.deleteOnClose && o.handle && o.rel) await o.handle.remove(o.rel);
  }

  async function read(req, msg, session, ctx) {
    const b = slice(msg, 64, 48);
    const length = b.readUInt32LE(4); const offset = Number(b.readBigUInt64LE(8));
    const o = findOpen(session, req, fidOf(msg, 80, ctx));
    if (!o) return fail(req, ST.FILE_CLOSED);
    if (o.pipe) {
      const next = o.pipe.out[0];
      if (!next) return fail(req, ST.PIPE_EMPTY);
      const part = next.subarray(0, length);
      if (part.length < next.length) o.pipe.out[0] = next.subarray(length); else o.pipe.out.shift();
      const head = Buffer.alloc(16); head.writeUInt16LE(17, 0); head[2] = 80; head.writeUInt32LE(part.length, 4);
      return respond(req, part.length < next.length ? ST.BUFFER_OVERFLOW : ST.OK, Buffer.concat([head, part]));
    }
    if (o.isDir) return fail(req, ST.INVALID_DEVICE_REQUEST);
    if (length > MAX_IO) return fail(req, ST.INVALID_PARAMETER);
    let data;
    if (o.spool?.loaded) {
      if (offset >= o.spool.size && length > 0) return fail(req, ST.END_OF_FILE);
      data = await o.spool.read(offset, length);
    } else {
      const st = await o.handle.stat(o.rel); const size = st.size ?? 0;
      if (offset >= size && length > 0) return fail(req, ST.END_OF_FILE);
      const end = Math.min(offset + length - 1, size - 1);
      const chunks = [];
      if (length > 0) { const { stream } = await o.handle.read(o.rel, { range: { start: offset, end } }); for await (const c of stream) chunks.push(c); }
      data = Buffer.concat(chunks).subarray(0, length);
    }
    hooksOf(o.tree).read?.(data.length);
    const head = Buffer.alloc(16); head.writeUInt16LE(17, 0); head[2] = 80; head.writeUInt32LE(data.length, 4);
    return ok(req, Buffer.concat([head, data.length ? data : Buffer.alloc(1)]));
  }

  async function write(req, msg, session, ctx) {
    const b = slice(msg, 64, 48);
    const dataOff = b.readUInt16LE(2); const length = b.readUInt32LE(4); const offset = Number(b.readBigUInt64LE(8));
    const o = findOpen(session, req, fidOf(msg, 80, ctx));
    if (!o) return fail(req, ST.FILE_CLOSED);
    if (o.pipe) {
      if (length > 65536) return fail(req, ST.INVALID_PARAMETER);
      o.pipe.out.push(...handleRpc(Buffer.from(slice(msg, dataOff, length)), o.pipe, sharesFor(session)));
      const out = Buffer.alloc(16); out.writeUInt16LE(17, 0); out.writeUInt32LE(length, 4);
      return ok(req, Buffer.concat([out, Buffer.alloc(1)]));
    }
    if (o.isDir || !o.writable || !o.spool) return fail(req, o.isDir ? ST.INVALID_DEVICE_REQUEST : ST.ACCESS_DENIED);
    if (length > MAX_IO) return fail(req, ST.INVALID_PARAMETER);
    const data = slice(msg, dataOff, length);
    await o.spool.materialize(readAllOf(o.handle, o.rel));
    await o.spool.write(data, offset);
    hooksOf(o.tree).write?.(length);
    const out = Buffer.alloc(16); out.writeUInt16LE(17, 0); out.writeUInt32LE(length, 4);
    return ok(req, Buffer.concat([out, Buffer.alloc(1)]));
  }

  // ---- listage de dossier -----------------------------------------------------------------------------------------------------
  async function queryDirectory(req, msg, session, ctx) {
    const b = slice(msg, 64, 32);
    const cls = b[2]; const flags = b[3]; const outLen = b.readUInt32LE(28);
    const o = findOpen(session, req, fidOf(msg, 72, ctx));
    if (!o) return fail(req, ST.FILE_CLOSED);
    if (!o.isDir) return fail(req, ST.INVALID_PARAMETER);
    if (!Object.hasOwn(DIR_CLASSES, cls)) return fail(req, ST.INVALID_INFO_CLASS);
    const pattern = slice(msg, b.readUInt16LE(24), b.readUInt16LE(26)).toString('utf16le');
    if (!o.enumerated || (flags & (0x1 | 0x10))) {
      const re = patternToRegExp(pattern);
      let items;
      if (o.isRoot) items = [...o.tree.mounts.values()].map((m) => ({ name: m.name, type: 'dir', size: 0, modifiedAt: new Date() }));
      else {
        items = await o.handle.listAll(o.rel);
        if (o.atShareRoot) { // montages superposés à la racine : ils masquent l'entrée homonyme
          const over = [...o.tree.mounts.values()];
          const hidden = new Set(over.map((m) => m.name.toLowerCase()));
          items = [...items.filter((x) => !hidden.has(x.name.toLowerCase())), ...over.map((m) => ({ name: m.name, type: 'dir', size: 0, modifiedAt: new Date() }))];
        }
      }
      const rows = items.filter((x) => x.type !== 'link').map((x, i) => ({ name: x.name, dir: x.type === 'dir', size: x.size ?? 0, mtime: x.modifiedAt, id: i + 3 }))
        .sort((p, q) => p.name.toLowerCase().localeCompare(q.name.toLowerCase()));
      const dots = [{ name: '.', dir: true, size: 0, mtime: o.mtime, id: 1 }, { name: '..', dir: true, size: 0, mtime: o.mtime, id: 2 }];
      o.enumerated = { rows: [...dots, ...rows].filter((r) => !re || re.test(r.name)), pos: 0, first: true };
    }
    const en = o.enumerated;
    const rest = en.rows.slice(en.pos);
    if (rest.length === 0) { const status = en.first ? ST.NO_SUCH_FILE : ST.NO_MORE_FILES; en.first = false; return fail(req, status); }
    const { buf, count } = packEntries(cls, rest, Math.min(outLen, MAX_IO), { readonly: o.level !== 'write', single: (flags & 0x2) !== 0 });
    if (count === 0) return fail(req, ST.INFO_LENGTH_MISMATCH);
    en.pos += count; en.first = false;
    const head = Buffer.alloc(8); head.writeUInt16LE(9, 0); head.writeUInt16LE(72, 2); head.writeUInt32LE(buf.length, 4);
    return ok(req, Buffer.concat([head, buf]));
  }

  // ---- informations --------------------------------------------------------------------------------------------------------------
  async function queryInfo(req, msg, session, ctx) {
    const b = slice(msg, 64, 40);
    const type = b[2]; const cls = b[3]; const outLen = b.readUInt32LE(4);
    const o = findOpen(session, req, fidOf(msg, 88, ctx));
    if (!o) return fail(req, ST.FILE_CLOSED);
    let data = null;
    if (type === 1) {
      if (o.handle && !o.isRoot && o.rel && !o.spool?.loaded) { try { const st = await o.handle.stat(o.rel); o.size = st.size ?? o.size; o.mtime = st.modifiedAt ?? o.mtime; } catch { /* garde la valeur d'ouverture */ } }
      data = fileInfo(cls, entryView(o), { readonly: o.level !== 'write', deletePending: o.deleteOnClose, fullName: o.fullName });
    } else if (type === 2) data = fsInfo(cls, { readonly: o.level !== 'write' });
    else return fail(req, ST.NOT_SUPPORTED);
    if (!data) return fail(req, ST.INVALID_INFO_CLASS);
    if (data.length > outLen) {
      const head = Buffer.alloc(8); head.writeUInt16LE(9, 0); head.writeUInt16LE(72, 2); head.writeUInt32LE(outLen, 4);
      return respond(req, ST.BUFFER_OVERFLOW, Buffer.concat([head, data.subarray(0, outLen)]));
    }
    const head = Buffer.alloc(8); head.writeUInt16LE(9, 0); head.writeUInt16LE(72, 2); head.writeUInt32LE(data.length, 4);
    return ok(req, Buffer.concat([head, data]));
  }

  async function setInfo(req, msg, session, ctx) {
    const b = slice(msg, 64, 32);
    const type = b[2]; const cls = b[3]; const len = b.readUInt32LE(4);
    const buf = slice(msg, b.readUInt16LE(8), len);
    const o = findOpen(session, req, fidOf(msg, 80, ctx));
    if (!o) return fail(req, ST.FILE_CLOSED);
    const done = () => ok(req, Buffer.from([2, 0]));
    if (type !== 1) return fail(req, ST.NOT_SUPPORTED);
    if (cls === 4 || cls === 14 || cls === 16 || cls === 19) return done(); // attributs, horodatages, position : acceptés sans effet
    if (!o.writable || o.isRoot || !o.rel) return fail(req, ST.ACCESS_DENIED);
    if (cls === 13) { // suppression à la fermeture
      const del = buf[0] !== 0;
      if (del && o.isDir && (await o.handle.listAll(o.rel)).length) return fail(req, ST.DIRECTORY_NOT_EMPTY);
      o.deleteOnClose = del; return done();
    }
    if (cls === 20) { // taille
      if (o.isDir) return fail(req, ST.INVALID_PARAMETER);
      await o.spool.materialize(readAllOf(o.handle, o.rel));
      await o.spool.truncate(Number(buf.readBigUInt64LE(0))); return done();
    }
    if (cls === 10) { // renommage
      const replace = buf[0] !== 0;
      const nameLen = buf.readUInt32LE(16);
      const target = splitPath(slice(buf, 20, nameLen).toString('utf16le'));
      const tsub = o.tree.mounts.get(target[0]?.toLowerCase());
      const tmount = tsub ?? o.tree.root;
      if (!tmount || tmount !== o.mount) return fail(req, ST.NOT_SAME_DEVICE);
      const trel = tsub ? target.slice(1) : target;
      if (trel.length === 0) return fail(req, ST.ACCESS_DENIED);
      const found = await lookup(o.handle, trel);
      if (found.entry) {
        if (!replace && joinRel(found.segs).toLowerCase() !== o.rel.toLowerCase()) return fail(req, ST.OBJECT_NAME_COLLISION);
        if (found.entry.type === 'dir') return fail(req, ST.ACCESS_DENIED);
        if (joinRel(found.segs) !== o.rel) await o.handle.remove(joinRel(found.segs));
      }
      const dst = found.entry ? joinRel(found.segs) : joinRel([...found.parent, found.leaf]);
      if (o.spool?.dirty) await o.spool.flush(o.handle, o.rel);
      if (dst !== o.rel) await o.handle.rename(o.rel, dst);
      o.rel = dst; o.name = dst.split('/').at(-1); o.fullName = [o.mount.name, dst.replaceAll('/', '\\')].filter(Boolean).join('\\');
      return done();
    }
    return fail(req, ST.INVALID_INFO_CLASS);
  }

  /** Partages visibles de la session (publics + ceux dont le compte est reconnu) + IPC$ masqué. */
  function sharesFor(session) {
    const list = sharesOf().filter((x) => x.authMode === 'guest' || session.verified?.has(x)).map((x) => ({ name: x.name, comment: x.comment ?? '' }));
    list.push({ name: 'IPC$', comment: 'IPC', type: 0x80000003 });
    return list;
  }

  function ioctl(req, msg, session, ctx) {
    const b = slice(msg, 64, 56);
    const code = b.readUInt32LE(4);
    if (code === 0x0011c017) { // FSCTL_PIPE_TRANSCEIVE
      const o = findOpen(session, req, fidOf(msg, 72, ctx));
      if (!o?.pipe) return fail(req, ST.INVALID_DEVICE_REQUEST);
      const inCount = b.readUInt32LE(28);
      if (inCount > 65536) return fail(req, ST.INVALID_PARAMETER);
      const outs = handleRpc(Buffer.from(slice(msg, b.readUInt32LE(24), inCount)), o.pipe, sharesFor(session));
      const data = outs.shift() ?? Buffer.alloc(0);
      o.pipe.out.push(...outs);
      const head = Buffer.alloc(48); head.writeUInt16LE(49, 0); head.writeUInt32LE(code, 4); fidOf(msg, 72, ctx).copy(head, 8);
      head.writeUInt32LE(112, 24); head.writeUInt32LE(0, 28); head.writeUInt32LE(112, 32); head.writeUInt32LE(data.length, 36);
      return ok(req, Buffer.concat([head, data]));
    }
    if (code !== 0x00140204) return fail(req, code === 0x00060194 ? ST.FS_DRIVER_REQUIRED : ST.NOT_SUPPORTED);
    const out = Buffer.alloc(24); out.writeUInt32LE(0x4, 0); opts.guid.copy(out, 4); out.writeUInt16LE(0x1 | (allSigned() ? 0x2 : 0), 20); out.writeUInt16LE(dialect, 22);
    const head = Buffer.alloc(48); head.writeUInt16LE(49, 0); head.writeUInt32LE(code, 4); fileIdOf(0).fill(0xff).copy(head, 8);
    head.writeUInt32LE(112, 24); head.writeUInt32LE(0, 28); head.writeUInt32LE(112, 32); head.writeUInt32LE(out.length, 36);
    return ok(req, Buffer.concat([head, out]));
  }

  // ---- distribution --------------------------------------------------------------------------------------------------------------
  const EMPTY = () => Buffer.from([4, 0, 0, 0]);
  async function dispatch(req, msg, ctx) {
    if (req.command === CMD.NEGOTIATE) return negotiate(req, msg);
    if (!negotiated) return fail(req, ST.INVALID_PARAMETER);
    if (req.command === CMD.SESSION_SETUP) return sessionSetup(req, msg);
    if (req.command === CMD.ECHO) return ok(req, EMPTY());
    const session = sessionOf(req);
    if (!session) return fail(req, ST.USER_SESSION_DELETED);
    hooksOf(session.trees.get(req.treeId)).request?.(req.command);
    // Signature des requêtes : vérifiée dès que la session en porte une clé.
    if (session.signKey && !session.guest) {
      if (req.flags & FLAG.SIGNED) { if (!sigOf(session, msg).equals(req.signature)) return fail(req, ST.ACCESS_DENIED); }
      else if (session.requireSign) return fail(req, ST.ACCESS_DENIED);
    }
    switch (req.command) {
      case CMD.LOGOFF: { for (const t of session.trees.values()) await closeTree(t); sessions.delete(session.id); return ok(req, EMPTY()); }
      case CMD.TREE_CONNECT: return treeConnect(req, msg, session);
      case CMD.TREE_DISCONNECT: { const t = session.trees.get(req.treeId); if (!t) return fail(req, ST.NETWORK_NAME_DELETED); await closeTree(t); session.trees.delete(req.treeId); return ok(req, EMPTY()); }
      case CMD.CREATE: return create(req, msg, session, ctx);
      case CMD.CLOSE: return close(req, msg, session, ctx);
      case CMD.READ: return read(req, msg, session, ctx);
      case CMD.WRITE: return write(req, msg, session, ctx);
      case CMD.FLUSH: return findOpen(session, req, fidOf(msg, 72, ctx)) ? ok(req, EMPTY()) : fail(req, ST.FILE_CLOSED);
      case CMD.LOCK: return ok(req, Buffer.from([4, 0, 0, 0]));
      case CMD.QUERY_DIRECTORY: return queryDirectory(req, msg, session, ctx);
      case CMD.QUERY_INFO: return queryInfo(req, msg, session, ctx);
      case CMD.SET_INFO: return setInfo(req, msg, session, ctx);
      case CMD.IOCTL: return ioctl(req, msg, session, ctx);
      case CMD.CHANGE_NOTIFY: return fail(req, ST.NOT_SUPPORTED);
      default: return fail(req, ST.NOT_SUPPORTED);
    }
  }

  async function closeTree(t) {
    for (const o of t.opens?.values() ?? []) { try { await finishOpen(o); } catch { /* connexion terminée : on ne peut plus rapporter l'erreur */ } await o.spool?.dispose(); }
    t.opens?.clear();
  }

  async function handleSmb2(frame) {
    const responses = [];
    let off = 0; const ctx = { lastFile: 0, lastStatus: ST.OK, session: 0n, tree: 0 };
    while (off < frame.length) {
      if (frame.length - off < 64 || frame.readUInt32LE(off) !== 0x424d53fe) return kill();
      const h = frame.subarray(off);
      const next = h.readUInt32LE(20);
      const total = next ? next : h.length;
      if (next && (next < 64 || next % 8 !== 0 || off + next > frame.length)) return kill();
      const msg = h.subarray(0, total);
      const req = { creditCharge: msg.readUInt16LE(6), command: msg.readUInt16LE(12), credits: msg.readUInt16LE(14), flags: msg.readUInt32LE(16), messageId: msg.readBigUInt64LE(24), treeId: msg.readUInt32LE(36), sessionId: msg.readBigUInt64LE(40), signature: Buffer.from(msg.subarray(48, 64)) };
      if (req.flags & FLAG.RELATED) { if (req.sessionId === 0xffffffffffffffffn || req.sessionId === 0n) req.sessionId = ctx.session; if (req.treeId === 0xffffffff) req.treeId = ctx.tree; }
      ctx.session = req.sessionId; ctx.tree = req.treeId;
      if (req.command === CMD.CANCEL) { off += total; if (!next) break; continue; }
      let res;
      try {
        if (req.flags & FLAG.RELATED && ctx.lastStatus !== ST.OK && !ctx.lastFile) res = fail(req, ctx.lastStatus);
        else res = await dispatch(req, msg, ctx);
      } catch (e) {
        if (e?.code === 'SMB_TRUNCATED') return kill();
        res = fail(req, e instanceof SmbError ? e.status : statusOfStorage(e?.code));
        if (!(e instanceof SmbError) && !e?.code) opts.log?.warn?.({ code: 'INTERNAL' }, 'SMB : erreur interne');
      }
      ctx.lastStatus = res.status;
      // La création a réussi → l'identifiant peut servir aux requêtes liées ; sinon elles échouent avec le même statut.
      if (req.command === CMD.CREATE && res.status !== ST.OK) ctx.lastFile = 0;
      // Création de session / d'arbre : l'identifiant attribué sert aux requêtes liées suivantes.
      if (res.head.readUInt32LE(36)) ctx.tree = res.head.readUInt32LE(36);
      responses.push({ res, req });
      off += total; if (!next) break;
    }
    if (!responses.length) return undefined;
    const bufs = responses.map(({ res, req }, i) => {
      const last = i === responses.length - 1;
      let msg = Buffer.concat([res.head, res.body]);
      if (!last) { const padded = Buffer.alloc(align8(msg.length)); msg.copy(padded); msg = padded; msg.writeUInt32LE(msg.length, 20); }
      // Signature sur le message complet (remplissage compris).
      res.head = msg.subarray(0, 64); res.body = msg.subarray(64);
      const out = finalize(res, req);
      return out;
    });
    return send(Buffer.concat(bufs));
  }

  async function onFrame(frame) {
    try {
      if (frame.length >= 4 && frame[0] === 0xff && frame.toString('latin1', 1, 4) === 'SMB') return await smb1Negotiate(frame);
      return await handleSmb2(frame);
    } catch (e) { opts.log?.warn?.({ code: e?.code }, 'SMB : trame rejetée'); return kill(); }
  }

  // ---- cadrage NetBIOS ---------------------------------------------------------------------------------------------------------------
  const drain = () => {
    while (buffered.length >= 4) {
      if (buffered[0] !== 0) return kill();
      const len = (buffered[1] << 16) | (buffered[2] << 8) | buffered[3];
      if (len > L.maxFrame) return kill();
      if (buffered.length < 4 + len) return undefined;
      const frame = buffered.subarray(4, 4 + len);
      buffered = buffered.subarray(4 + len);
      if (len === 0) continue;
      inBytes += len;
      if (inBytes > 4 * L.maxFrame) socket.pause();
      chain = chain.then(() => onFrame(frame)).finally(() => { inBytes -= len; if (!closed && socket.isPaused() && inBytes < 2 * L.maxFrame) socket.resume(); });
    }
    return undefined;
  };
  socket.on('data', (d) => { buffered = buffered.length ? Buffer.concat([buffered, d]) : d; drain(); });
  socket.on('error', () => {});
  socket.on('close', () => {
    closed = true;
    chain = chain.then(async () => { for (const s of sessions.values()) for (const t of s.trees.values()) { for (const o of t.opens?.values() ?? []) await o.spool?.dispose(); t.opens?.clear(); } sessions.clear(); }).catch(() => {});
  });
}
