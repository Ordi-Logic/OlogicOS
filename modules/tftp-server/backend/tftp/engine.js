import { createReadStream, createWriteStream, promises as fsp } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { OP, ERR, errorPacket, ackPacket, dataPacket, oackPacket, parseRequest, parseSessionPacket, negotiate, toNetascii, fromNetascii } from './protocol.js';
import { resolveRequestPath } from './vfs.js';

/**
 * Moteur TFTP : traite une requête RRQ/WRQ reçue sur le port d'écoute. Le transfert se fait sur une session UDP éphémère fournie par le cœur
 * (`udp.openSession()`, le « TID » du serveur) : le module ne voit jamais de socket. Lecture seule par défaut ; l'écriture ne crée que de
 * nouveaux fichiers (jamais d'écrasement), via un fichier temporaire 0600 borné par `maxFileMb`.
 *
 * env = { cfg, acquire(ip) → release|null, fs: { stat(rel), read(rel), write(rel, stream, opts), canWrite() }, stats, record(entry), tmpDir }
 */

const code = (e) => (typeof e?.code === 'string' ? e.code : 'ERROR');

/** Boîte aux lettres d'une session : `next(ms)` rend le prochain datagramme ou `null` (délai ou session fermée). */
function inbox(sess) {
  const q = []; let wake = null; let closed = false;
  sess.onMessage((m) => { q.push(m); wake?.(); });
  sess.onClose(() => { closed = true; wake?.(); });
  return {
    get closed() { return closed; },
    next: (ms) => new Promise((resolve) => {
      if (q.length) return resolve(q.shift());
      if (closed) return resolve(null);
      const t = setTimeout(() => { wake = null; resolve(null); }, ms);
      wake = () => { clearTimeout(t); wake = null; resolve(q.shift() ?? null); };
      return undefined;
    }),
  };
}

/** Lecteur séquentiel : `take(n)` rend exactement `n` octets, moins en fin de fichier. */
function reader(stream) {
  const it = stream[Symbol.asyncIterator]();
  let buf = Buffer.alloc(0); let done = false;
  return {
    async take(n) {
      while (buf.length < n && !done) {
        const r = await it.next();
        if (r.done) done = true; else buf = buf.length ? Buffer.concat([buf, r.value]) : r.value;
      }
      const out = buf.subarray(0, n); buf = buf.subarray(n);
      return out;
    },
    close() { stream.destroy?.(); },
  };
}

class Abort extends Error { constructor(c) { super(c); this.code = c; } }

async function sendFile({ sess, box, rd, params, oack, retries, onBytes }) {
  const { blksize, windowsize } = params;
  const timeoutMs = params.timeoutSec * 1000;
  if (oack) {
    for (let tries = 0; ; tries++) {
      await sess.send(oack);
      const m = await box.next(timeoutMs);
      if (!m) { if (box.closed || tries >= retries) throw new Abort('TIMEOUT'); continue; }
      const p = parseSessionPacket(m);
      if (p?.op === OP.ERROR) throw new Abort('CLIENT_ERROR');
      if (p?.op === OP.ACK && p.block === 0) break;
    }
  }
  let abs = 0; let eof = false; let tries = 0; let bytes = 0;
  const win = [];
  for (;;) {
    const fresh = [];
    while (!eof && win.length < windowsize) {
      const data = await rd.take(blksize);
      abs++;
      const w = { abs, pkt: dataPacket(abs, data), len: data.length };
      win.push(w); fresh.push(w);
      if (data.length < blksize) eof = true;
    }
    for (const w of fresh) await sess.send(w.pkt);
    const m = await box.next(timeoutMs);
    if (!m) {
      if (box.closed || ++tries > retries) throw new Abort('TIMEOUT');
      for (const w of win) await sess.send(w.pkt);
      continue;
    }
    const p = parseSessionPacket(m);
    if (!p) continue;
    if (p.op === OP.ERROR) throw new Abort('CLIENT_ERROR');
    if (p.op !== OP.ACK) continue;
    const idx = win.findIndex((w) => (w.abs & 0xffff) === p.block);
    if (idx < 0) continue; // ACK dupliqué ou ancien : ignoré (pas de retransmission, évite le « sorcerer's apprentice »)
    for (const w of win.splice(0, idx + 1)) { bytes += w.len; onBytes?.(w.len); }
    tries = 0;
    if (eof && win.length === 0) return bytes;
  }
}

async function receiveFile({ sess, box, params, first, retries, maxBytes, tmpFile, netascii, onBytes }) {
  const { blksize } = params;
  const timeoutMs = params.timeoutSec * 1000;
  const out = createWriteStream(tmpFile, { mode: 0o600 });
  const nstate = { cr: false };
  let expected = 1; let bytes = 0; let tries = 0; let last = first; let finalAck = null;
  try {
    await sess.send(first);
    for (;;) {
      const m = await box.next(timeoutMs);
      if (!m) { if (box.closed || ++tries > retries) throw new Abort('TIMEOUT'); await sess.send(last); continue; }
      const p = parseSessionPacket(m);
      if (!p) continue;
      if (p.op === OP.ERROR) throw new Abort('CLIENT_ERROR');
      if (p.op !== OP.DATA || p.data.length > blksize) continue;
      if (p.block !== (expected & 0xffff)) { if (p.block === ((expected - 1) & 0xffff)) await sess.send(last); continue; }
      bytes += p.data.length;
      if (bytes > maxBytes) throw new Abort('TOO_LARGE');
      const chunk = netascii ? fromNetascii(p.data, nstate) : p.data;
      if (chunk.length && !out.write(chunk)) await once(out, 'drain');
      onBytes?.(p.data.length);
      last = ackPacket(expected);
      tries = 0; expected++;
      // Dernier bloc : l'ACK n'est envoyé qu'après l'écriture dans la source (le client ne doit pas croire à un succès qui échouerait ensuite).
      if (p.data.length < blksize) { finalAck = last; break; }
      await sess.send(last);
    }
    out.end(); await once(out, 'finish');
    return { bytes, finalAck };
  } finally { if (!out.writableFinished) out.destroy(); }
}

export async function handleRequest(msg, rinfo, udp, env) {
  const { cfg, stats } = env;
  const req = parseRequest(msg);
  if (!req) return; // malformé : silence
  const ip = udp.clientIp;
  const reply = (c) => udp.send(errorPacket(c));
  const kind = req.op === OP.WRQ ? 'write' : 'read';
  const rec = (o) => env.record({ ts: new Date(), ip, op: kind, file: String(req.filename).replace(/[^\x20-\x7e]/g, '?').slice(0, 255), ...o }); // eslint-disable-line no-control-regex

  if (req.mode !== 'octet' && !(req.mode === 'netascii' && cfg.allowNetascii)) { await reply(ERR.ILLEGAL); return rec({ ok: false, code: 'MODE' }); }
  const rel = resolveRequestPath(req.filename, cfg.rootPath);
  if (!rel) { stats.denied(); await reply(ERR.ACCESS); return rec({ ok: false, code: 'PATH' }); }
  if (kind === 'write' && (cfg.readOnly || !(await env.fs.canWrite()))) { stats.denied(); await reply(ERR.ACCESS); return rec({ ok: false, code: 'READ_ONLY' }); }

  let info = null;
  try { info = await env.fs.stat(rel); } catch (e) { if (kind === 'read') { await reply(ERR.NOT_FOUND); return rec({ ok: false, code: code(e) === 'NOT_FOUND' ? 'NOT_FOUND' : 'SOURCE' }); } }
  if (kind === 'read' && info?.type !== 'file') { await reply(ERR.NOT_FOUND); return rec({ ok: false, code: 'NOT_FOUND' }); }
  if (kind === 'write' && info) { await reply(ERR.EXISTS); return rec({ ok: false, code: 'EXISTS' }); }

  const release = env.acquire(ip);
  if (!release) { await udp.send(errorPacket(ERR.UNDEFINED, 'Server busy')); stats.denied(); return rec({ ok: false, code: 'BUSY' }); }
  let sess = null; let tmp = null; let rd = null; let bytes = 0;
  const netascii = req.mode === 'netascii';
  stats.open(kind);
  try {
    sess = await udp.openSession();
    if (!sess) { await udp.send(errorPacket(ERR.UNDEFINED, 'Server busy')); stats.denied(); return rec({ ok: false, code: 'BUSY' }); }
    const box = inbox(sess);
    const sizeForNeg = netascii ? null : info?.size ?? null; // netascii change la taille : tsize non annoncé
    const { accepted, params } = negotiate(req, cfg, { fileSize: sizeForNeg });
    if (netascii) delete accepted.tsize;
    const oack = Object.keys(accepted).length ? oackPacket(accepted) : null;
    const t0 = Date.now();
    if (kind === 'read') {
      const r = await env.fs.read(rel);
      let stream = r.stream;
      if (netascii) stream = r.stream.pipe(new Transform({ transform(c, _e, cb) { cb(null, toNetascii(c)); } }));
      rd = reader(stream);
      bytes = await sendFile({ sess, box, rd, params, oack, retries: cfg.retries, onBytes: (n) => stats.read(n) });
    } else {
      const max = cfg.maxFileMb * 1024 * 1024;
      if (params.tsize !== null && params.tsize > max) { await sess.send(errorPacket(ERR.DISK_FULL)); return rec({ ok: false, code: 'TOO_LARGE' }); }
      const dir = await mkdtemp(join(env.tmpDir, 'tftp-'));
      tmp = { dir, file: join(dir, 'upload') };
      // Sans option : ACK 0 ; avec options : OACK (windowsize n'est pas négocié en écriture → retiré).
      delete accepted.windowsize;
      const first = Object.keys(accepted).length ? oackPacket(accepted) : ackPacket(0);
      const got = await receiveFile({ sess, box, params, first, retries: cfg.retries, maxBytes: max, tmpFile: tmp.file, netascii, onBytes: (n) => stats.write(n) });
      bytes = got.bytes;
      const size = (await fsp.stat(tmp.file)).size;
      await env.fs.write(rel, size === 0 ? Readable.from([]) : createReadStream(tmp.file), { size });
      await sess.send(got.finalAck);
    }
    rec({ ok: true, bytes, ms: Date.now() - t0 });
  } catch (e) {
    const c = e instanceof Abort ? e.code : code(e);
    if (c !== 'CLIENT_ERROR') stats.error();
    const ec = c === 'TOO_LARGE' ? ERR.DISK_FULL : c === 'EXISTS' ? ERR.EXISTS : c === 'NOT_FOUND' ? ERR.NOT_FOUND : ERR.UNDEFINED;
    if (sess && c !== 'CLIENT_ERROR') await sess.send(errorPacket(ec, ec === ERR.UNDEFINED ? 'Transfer failed' : undefined)).catch(() => {});
    rec({ ok: false, code: c, bytes });
  } finally {
    rd?.close();
    sess?.close();
    stats.close(); release();
    if (tmp) await rm(tmp.dir, { recursive: true, force: true }).catch(() => {});
  }
}
