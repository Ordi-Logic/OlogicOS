import fs from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { resolvePath, createTree, FtpError } from './vfs.js';
import { unixLine, factsLine, mdtm, sortEntries } from './listing.js';

const MAX_LINE = 4096;
const MAX_QUEUE = 50;
const MAX_BAD_LOGINS = 5;
const DATA_WAIT_MS = 30_000;
const ANON = new Set(['anonymous', 'ftp']);
const PRE_AUTH = new Set(['USER', 'PASS', 'QUIT', 'NOOP', 'SYST', 'FEAT', 'OPTS', 'AUTH', 'PBSZ', 'PROT', 'ABOR', 'HELP']);
const TLS_FIRST = new Set(['AUTH', 'QUIT', 'NOOP', 'SYST', 'FEAT', 'OPTS', 'PBSZ', 'PROT', 'ABOR', 'HELP']);

const errReply = (e) => {
  if (e instanceof FtpError) return [e.reply, e.code === 'READ_ONLY' ? 'Permission denied.' : e.code === 'CROSS_MOUNT' ? 'Cannot move between mount points.' : e.code === 'MOUNT_POINT' ? 'Mount point is protected.' : e.code === 'INVALID' ? 'Invalid path.' : 'Action not taken.'];
  switch (e?.code) {
    case 'NOT_FOUND': return [550, 'No such file or directory.'];
    case 'NOT_DIR': return [550, 'Not a directory.'];
    case 'EXISTS': return [550, 'Already exists.'];
    case 'NOT_EMPTY': return [550, 'Directory not empty.'];
    case 'INVALID_INPUT': return [553, 'Invalid name.'];
    case 'TOO_LARGE': return [552, 'File too large.'];
    case 'ABORTED': return [426, 'Transfer aborted.'];
    case 'UNSUPPORTED': return [550, 'Not supported by this storage.'];
    default: return [451, 'Local error in processing.']; // jamais le détail d'une erreur de pilote (peut contenir un hôte, un chemin…)
  }
};

/** Reçoit `src` dans un fichier temporaire 0600 (borné) ; `prefill` = contenu existant pour APPE. */
async function toTemp(src, { tmpDir, max, prefill, signal, onBytes }) {
  const file = path.join(tmpDir, `olo-ftp-${randomBytes(8).toString('hex')}`);
  const out = createWriteStream(file, { flags: 'wx', mode: 0o600 });
  let size = 0;
  const tooLarge = () => Object.assign(new Error('TOO_LARGE'), { code: 'TOO_LARGE' });
  try {
    if (prefill) for await (const c of prefill) { size += c.length; if (size > max) throw tooLarge(); if (!out.write(c)) await once(out, 'drain'); }
    const counter = new Transform({ transform(c, _e, cb) { size += c.length; onBytes?.(c.length); if (size > max) return cb(tooLarge()); return cb(null, c); } });
    await pipeline(src, counter, out, { signal });
    return { file, size };
  } catch (e) { out.destroy(); await fs.rm(file, { force: true }).catch(() => {}); throw e; }
}

/**
 * Session de contrôle FTP/FTPS. Traitement **sériel** des commandes (sauf ABOR). Le moteur ne voit ni `ctx` ni le cœur :
 * @param {import('node:net').Socket} socket
 * @param {object} o
 * @param {string} o.clientIp
 * @param {string} [o.banner]
 * @param {{ mode: 'off'|'optional'|'required', upgrade?: (s: import('node:net').Socket) => import('node:net').Socket }} o.tls
 * @param {boolean} o.anonymous  connexion anonyme acceptée
 * @param {(user: string, pass: string) => Promise<{ ok: boolean, principal?: object }>} o.authenticate
 * @param {(principal: object) => Promise<{ path: string[], level: string, open: () => Promise<any> }[]>} o.mounts
 * @param {{ open: (clientIp: string) => Promise<{ port: number, host: string|null, accept: (ms: number) => Promise<import('node:net').Socket>, close: () => void } | null> }} o.pasv
 * @param {{ maxFileBytes: number, idleMs: number }} o.limits
 */
export function handleSession(socket, o) {
  const log = o.log ?? {};
  const hooks = o.hooks ?? {};
  const tmpDir = o.tmpDir;
  let sock = socket;
  let tlsOn = false; let protP = false; let sawPbsz = false;
  let user = null; let principal = null; let tree = null; let bad = 0;
  let cwd = []; let rest = 0; let rnfr = null; let pasv = null;
  let xfer = null; let closed = false; let queued = 0; let chain = Promise.resolve();
  const dec = new StringDecoder('utf8');
  let buf = '';

  const write = (s) => { if (!closed && sock.writable) sock.write(s); };
  const reply = (code, text) => write(`${code} ${text}\r\n`);
  const multi = (code, head, lines, tail) => write(`${code}-${head}\r\n${lines.map((l) => ` ${l}\r\n`).join('')}${code} ${tail}\r\n`);
  const authed = () => !!principal;

  function destroy() {
    if (closed) return;
    closed = true;
    xfer?.abort(); pasv?.close(); pasv = null;
    sock.destroy();
  }

  // --- données -----------------------------------------------------------------------------------------------------
  async function dataSocket() {
    if (!pasv) throw new FtpError('NO_DATA', 425);
    const r = pasv; pasv = null;
    try {
      let ds = await r.accept(DATA_WAIT_MS);
      if (protP) ds = o.tls.upgrade(ds);
      return ds;
    } catch { throw new FtpError('NO_DATA', 425); } finally { r.close(); }
  }
  /** Exécute `fn(ds, signal)` avec 150 / 226, annulable par ABOR. */
  async function transfer(fn) {
    if (o.tls.mode === 'required' && !protP) { reply(522, 'Data connection must be protected (PROT P).'); pasv?.close(); pasv = null; return; }
    const ds = await dataSocket().catch((e) => { reply(e.reply ?? 425, "Can't open data connection."); return null; });
    if (!ds) return;
    const ac = new AbortController();
    xfer = { abort: () => { ac.abort(); ds.destroy(); }, aborted: false };
    const mine = xfer;
    ds.on('error', () => {});
    reply(150, 'Opening data connection.');
    sock.setTimeout(0);
    try { await fn(ds, ac.signal); if (!mine.aborted && !closed) reply(226, 'Transfer complete.'); } catch (e) {
      if (mine.aborted) return;
      const [c, t] = errReply(e);
      reply(c, t);
    } finally { ds.destroy(); if (xfer === mine) xfer = null; if (!closed) sock.setTimeout(o.limits.idleMs); }
  }
  const sendText = (ds, text) => new Promise((resolve, reject) => { ds.once('error', reject); ds.end(Buffer.from(text, 'utf8'), resolve); });

  // --- commandes --------------------------------------------------------------------------------------------------------
  const pathArg = (arg) => resolvePath(cwd, String(arg ?? '').replace(/^-[A-Za-z]+\s*/, ''));
  const mustBeDir = async (segs) => { const e = await tree.stat(segs); if (e.type !== 'dir') throw new FtpError('NOT_DIR', 550); return e; };

  async function login(pass) {
    const name = user; user = null;
    const r = await o.authenticate(name, pass);
    if (!r?.ok) {
      reply(530, 'Login incorrect.');
      if (++bad >= MAX_BAD_LOGINS) { reply(421, 'Too many failed logins.'); destroy(); }
      return;
    }
    principal = r.principal;
    tree = createTree(await o.mounts(principal));
    cwd = [];
    reply(230, 'Login successful.');
  }

  const C = {
    async USER(a) {
      if (o.tls.mode === 'required' && !tlsOn) return reply(530, 'TLS required: send AUTH TLS first.');
      if (authed()) return reply(530, 'Already logged in.');
      user = String(a ?? '').slice(0, 128);
      if (!user) { user = null; return reply(501, 'Syntax error.'); }
      return reply(331, 'Password required.');
    },
    async PASS(a) {
      if (o.tls.mode === 'required' && !tlsOn) return reply(530, 'TLS required: send AUTH TLS first.');
      if (user === null) return reply(503, 'Login with USER first.');
      if (ANON.has(user.toLowerCase()) && !o.anonymous) { user = null; return reply(530, 'Anonymous access is disabled.'); }
      return login(String(a ?? '').slice(0, 512));
    },
    async QUIT() { reply(221, 'Goodbye.'); sock.end(); },
    async NOOP() { reply(200, 'OK.'); },
    async SYST() { reply(215, 'UNIX Type: L8'); },
    async HELP() { reply(214, 'No help available.'); },
    async FEAT() {
      const f = ['UTF8', 'MDTM', 'SIZE', 'REST STREAM', 'MLST type*;size*;modify*;perm*;', 'EPSV', 'PASV'];
      if (o.tls.mode !== 'off') f.push('AUTH TLS', 'PBSZ', 'PROT');
      multi(211, 'Features:', f, 'End');
    },
    async OPTS(a) {
      const [k, ...v] = String(a ?? '').toUpperCase().split(' ');
      if (k === 'UTF8') return reply(200, 'UTF8 is always on.');
      if (k === 'MLST') return reply(200, 'MLST OPTS type;size;modify;perm;');
      return reply(501, `Option ${k.slice(0, 20)} not understood${v.length ? '.' : '.'}`);
    },
    async AUTH(a) {
      const m = String(a ?? '').toUpperCase();
      if (o.tls.mode === 'off' || !o.tls.upgrade) return reply(534, 'TLS not available.');
      if (m !== 'TLS' && m !== 'TLS-C') return reply(504, 'Unsupported security mechanism.');
      if (tlsOn) return reply(503, 'TLS already active.');
      // Le client attend 234 avant de négocier : on rend la main au TLS dans le même tick (aucun octet de handshake n'est lu comme commande).
      sock.removeListener('data', onData);
      sock.write('234 Proceed with negotiation.\r\n');
      const t = o.tls.upgrade(sock);
      t.on('error', () => destroy());
      t.setTimeout(o.limits.idleMs, onTimeout);
      sock = t; attach(t); tlsOn = true;
      user = null; principal = null; tree = null; protP = false; sawPbsz = false; // RFC 4217 : l'état d'authentification repart de zéro
    },
    async PBSZ() { if (!tlsOn) return reply(503, 'Send AUTH TLS first.'); sawPbsz = true; return reply(200, 'PBSZ=0'); },
    async PROT(a) {
      if (!tlsOn || !sawPbsz) return reply(503, 'Send AUTH TLS and PBSZ first.');
      const l = String(a ?? '').toUpperCase();
      if (l === 'P') { protP = true; return reply(200, 'Data channel protected.'); }
      if (l === 'C') { if (o.tls.mode === 'required') return reply(534, 'Protection level required.'); protP = false; return reply(200, 'Data channel clear.'); }
      return reply(504, 'Unsupported protection level.');
    },
    async TYPE(a) { const t = String(a ?? '').toUpperCase().charAt(0); return t === 'A' || t === 'I' ? reply(200, `Type ${t}.`) : reply(504, 'Unsupported type.'); },
    async MODE(a) { return String(a).toUpperCase() === 'S' ? reply(200, 'Stream mode.') : reply(504, 'Only stream mode.'); },
    async STRU(a) { return String(a).toUpperCase() === 'F' ? reply(200, 'File structure.') : reply(504, 'Only file structure.'); },
    async ALLO() { reply(202, 'Not needed.'); },
    async PORT() { reply(502, 'Active mode is not supported; use passive mode.'); },
    async EPRT() { reply(502, 'Active mode is not supported; use passive mode.'); },
    async PWD() { reply(257, `"${`/${cwd.join('/')}`.replaceAll('"', '""')}" is the current directory.`); },
    async CWD(a) { const segs = pathArg(a); await mustBeDir(segs); cwd = segs; reply(250, 'Directory changed.'); },
    async CDUP() { cwd = cwd.slice(0, -1); reply(250, 'Directory changed.'); },
    async PASV() { return openPasv(false); },
    async EPSV(a) { if (String(a ?? '').toUpperCase() === 'ALL') return reply(200, 'OK.'); return openPasv(true); },
    async REST(a) { const n = Number(a); if (!/^\d{1,15}$/.test(String(a ?? '').trim()) || !Number.isSafeInteger(n)) return reply(501, 'Syntax error.'); rest = n; return reply(350, `Restarting at ${n}.`); },
    async SIZE(a) { const e = await tree.stat(pathArg(a)); if (e.type === 'dir') throw new FtpError('IS_DIR', 550); reply(213, String(e.size ?? 0)); },
    async MDTM(a) { const e = await tree.stat(pathArg(a)); reply(213, mdtm(e.modifiedAt)); },
    async MLST(a) {
      const segs = pathArg(a); const e = await tree.stat(segs);
      multi(250, `Listing /${segs.join('/')}`, [factsLine(e, `/${segs.join('/')}`)], 'End');
    },
    async STAT(a) {
      if (!String(a ?? '').trim()) return multi(211, 'FTP server status:', [`Connected to ${o.clientIp}`, authed() ? 'Logged in' : 'Not logged in', `TYPE: BINARY, STRUcture: File, MODE: Stream`], 'End');
      const segs = pathArg(a); const e = await tree.stat(segs);
      const rows = e.type === 'dir' ? await tree.listDir(segs) : [e];
      return multi(213, 'Status:', sortEntries(rows).map((x) => unixLine(x)), 'End');
    },
    async LIST(a) { return listing(a, (rows) => sortEntries(rows).map((x) => unixLine(x))); },
    async NLST(a) { return listing(a, (rows) => sortEntries(rows).map((x) => x.name)); },
    async MLSD(a) { return listing(a, (rows) => sortEntries(rows).map((x) => factsLine(x)), true); },
    async RETR(a) {
      const segs = pathArg(a); const e = await tree.stat(segs);
      if (e.type === 'dir') throw new FtpError('IS_DIR', 550);
      const { h, rel } = await tree.handleOf(segs);
      const start = rest; rest = 0;
      if (start > Number(e.size ?? 0)) throw new FtpError('REST', 554);
      await transfer(async (ds, signal) => {
        const opts = start > 0 ? { range: { start, end: Number(e.size) - 1 } } : {};
        const empty = Number(e.size) === 0 || start >= Number(e.size);
        const { stream } = empty ? { stream: Readable.from([]) } : await h.read(rel, opts);
        const count = new Transform({ transform(c, _x, cb) { hooks.read?.(c.length); cb(null, c); } });
        await pipeline(stream, count, ds, { signal });
      });
    },
    async STOR(a) { return store(a, false); },
    async APPE(a) { return store(a, true); },
    async DELE(a) {
      const segs = pathArg(a); const e = await tree.stat(segs);
      if (e.type === 'dir') throw new FtpError('IS_DIR', 550);
      const { m, rel } = tree.target(segs); await (await m.open()).remove(rel); reply(250, 'Deleted.');
    },
    async MKD(a) {
      const segs = pathArg(a);
      if (segs.length === 0 || tree.kids(segs).size) throw new FtpError('EXISTS', 550);
      const { m, rel } = tree.target(segs); await (await m.open()).mkdir(rel);
      reply(257, `"/${segs.join('/').replaceAll('"', '""')}" created.`);
    },
    async RMD(a) {
      const segs = pathArg(a); const e = await tree.stat(segs);
      if (e.type !== 'dir') throw new FtpError('NOT_DIR', 550);
      const { m, rel } = tree.target(segs); await (await m.open()).remove(rel); reply(250, 'Removed.'); // sans `recursive` : dossier non vide refusé
    },
    async RNFR(a) {
      const segs = pathArg(a); await tree.stat(segs); tree.target(segs); rnfr = segs; reply(350, 'Ready for RNTO.');
    },
    async RNTO(a) {
      if (!rnfr) return reply(503, 'Send RNFR first.');
      const from = rnfr; rnfr = null;
      const to = pathArg(a);
      const r = tree.rename(from, to);
      await (await r.m.open()).rename(r.from, r.to); reply(250, 'Renamed.');
    },
  };
  C.XPWD = C.PWD; C.XCWD = C.CWD; C.XCUP = C.CDUP; C.XMKD = C.MKD; C.XRMD = C.RMD;

  async function openPasv(extended) {
    pasv?.close(); pasv = null;
    const r = await o.pasv.open(o.clientIp).catch(() => null);
    if (!r) return reply(425, 'No passive port available.');
    pasv = r;
    if (extended) return reply(229, `Entering Extended Passive Mode (|||${r.port}|)`);
    if (!r.host || !/^\d+\.\d+\.\d+\.\d+$/.test(r.host)) { r.close(); pasv = null; return reply(501, 'PASV needs an IPv4 address; use EPSV.'); }
    return reply(227, `Entering Passive Mode (${r.host.split('.').join(',')},${r.port >> 8},${r.port & 255})`);
  }

  async function listing(a, fmt, strict = false) {
    const segs = pathArg(a); const e = await tree.stat(segs);
    if (e.type !== 'dir') {
      if (strict) throw new FtpError('NOT_DIR', 550);
      return transfer((ds) => sendText(ds, `${fmt([e])[0]}\r\n`));
    }
    const rows = await tree.listDir(segs);
    return transfer((ds) => sendText(ds, fmt(rows).map((l) => `${l}\r\n`).join('')));
  }

  async function store(a, append) {
    const segs = pathArg(a);
    if (segs.length === 0) throw new FtpError('ROOT', 550);
    let existing = null;
    try { existing = await tree.stat(segs); } catch (e) { if (e?.code !== 'NOT_FOUND') throw e; }
    if (existing?.type === 'dir') throw new FtpError('IS_DIR', 550);
    const { m, rel } = tree.target(segs);
    if (rest > 0) { rest = 0; throw new FtpError('REST', 554); }
    const h = await m.open();
    const max = o.limits.maxFileBytes;
    await transfer(async (ds, signal) => {
      const prefill = append && existing ? (await h.read(rel)).stream : null;
      const { file, size } = await toTemp(ds, { tmpDir, max, prefill, signal, onBytes: (n) => hooks.write?.(n) });
      try { await h.write(rel, size === 0 ? Readable.from([]) : createReadStream(file), { overwrite: true, size }); } finally { await fs.rm(file, { force: true }).catch(() => {}); }
    });
  }

  // --- boucle de lecture -------------------------------------------------------------------------------------------------
  async function exec(line) {
    const i = line.indexOf(' ');
    const cmd = (i < 0 ? line : line.slice(0, i)).toUpperCase();
    const arg = i < 0 ? '' : line.slice(i + 1);
    hooks.request?.();
    const fn = Object.hasOwn(C, cmd) ? C[cmd] : null;
    if (!fn) return reply(500, 'Unknown command.');
    if (o.tls.mode === 'required' && !tlsOn && !TLS_FIRST.has(cmd)) return reply(530, 'TLS required: send AUTH TLS first.');
    if (!authed() && !PRE_AUTH.has(cmd)) return reply(530, 'Please login with USER and PASS.');
    if (cmd !== 'RNTO') rnfr = null; // RNFR le repose lui-même ; toute autre commande annule le renommage en cours
    try { await fn(arg); } catch (e) {
      if (closed) return;
      const [c, t] = errReply(e);
      log.debug?.({ cmd, code: e?.code }, 'FTP : commande refusée');
      reply(c, t);
    }
  }

  function onLine(line) {
    const up = line.slice(0, 4).toUpperCase().trim();
    if (up === 'ABOR') {
      if (xfer) { xfer.aborted = true; xfer.abort(); reply(426, 'Transfer aborted.'); }
      reply(226, 'Abort successful.');
      return;
    }
    if (++queued > MAX_QUEUE) { reply(421, 'Too many pipelined commands.'); destroy(); return; }
    chain = chain.then(() => (closed ? null : exec(line))).catch(() => {}).finally(() => { queued--; });
  }

  function onData(chunk) {
    buf += dec.write(chunk);
    let n;
    // eslint-disable-next-line no-cond-assign
    while ((n = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, n).replace(/\r$/, ''); buf = buf.slice(n + 1);
      if (line.length > MAX_LINE) { reply(500, 'Line too long.'); destroy(); return; }
      if (line.trim()) onLine(line);
    }
    if (buf.length > MAX_LINE) { reply(500, 'Line too long.'); destroy(); }
  }
  const onTimeout = () => { reply(421, 'Idle timeout.'); destroy(); };
  function attach(s) { s.on('data', onData); s.on('close', destroy); s.on('error', destroy); }

  socket.setNoDelay?.(true);
  socket.setTimeout(o.limits.idleMs, onTimeout);
  attach(socket);
  reply(220, o.banner ?? 'FTP server ready.');
  return { destroy };
}
