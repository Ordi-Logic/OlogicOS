/** Paquets TFTP (RFC 1350) et options (RFC 2347 blksize 2348, tsize 2349, timeout, windowsize 7440). JS pur, sans E/S. */

export const OP = { RRQ: 1, WRQ: 2, DATA: 3, ACK: 4, ERROR: 5, OACK: 6 };
export const ERR = { UNDEFINED: 0, NOT_FOUND: 1, ACCESS: 2, DISK_FULL: 3, ILLEGAL: 4, UNKNOWN_TID: 5, EXISTS: 6, NO_USER: 7, OPTION: 8 };
export const MIN_BLKSIZE = 8;
export const MAX_BLKSIZE = 65464;
// Messages génériques : jamais de chemin, de nom de source ni de message de pilote vers le client.
const MESSAGES = { 0: 'Error', 1: 'File not found', 2: 'Access violation', 3: 'Disk full or allocation exceeded', 4: 'Illegal TFTP operation', 5: 'Unknown transfer ID', 6: 'File already exists', 7: 'No such user', 8: 'Option negotiation failed' };

export const errorPacket = (code, msg = MESSAGES[code] ?? 'Error') => {
  const m = Buffer.from(msg, 'ascii');
  const b = Buffer.alloc(5 + m.length);
  b.writeUInt16BE(OP.ERROR, 0); b.writeUInt16BE(code, 2); m.copy(b, 4);
  return b;
};
export const ackPacket = (block) => { const b = Buffer.alloc(4); b.writeUInt16BE(OP.ACK, 0); b.writeUInt16BE(block & 0xffff, 2); return b; };
export const dataPacket = (block, data) => {
  const b = Buffer.alloc(4 + data.length);
  b.writeUInt16BE(OP.DATA, 0); b.writeUInt16BE(block & 0xffff, 2); data.copy(b, 4);
  return b;
};
export const oackPacket = (opts) => {
  const parts = [Buffer.from([0, OP.OACK])];
  for (const [k, v] of Object.entries(opts)) parts.push(Buffer.from(`${k}\0${v}\0`, 'ascii'));
  return Buffer.concat(parts);
};

const readZ = (buf, from) => {
  const i = buf.indexOf(0, from);
  return i < 0 ? null : { s: buf.toString('latin1', from, i), next: i + 1 };
};

/** RRQ/WRQ → `{ op, filename, mode, options }` ; `null` si malformé (aucune réponse : pas d'amplification). */
export function parseRequest(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 6 || buf.length > 2048) return null;
  const op = buf.readUInt16BE(0);
  if (op !== OP.RRQ && op !== OP.WRQ) return null;
  const f = readZ(buf, 2); if (!f || !f.s) return null;
  const m = readZ(buf, f.next); if (!m) return null;
  const mode = m.s.toLowerCase();
  const options = new Map();
  let pos = m.next;
  while (pos < buf.length) {
    const k = readZ(buf, pos); if (!k) return null;
    const v = readZ(buf, k.next); if (!v) return null;
    const key = k.s.toLowerCase();
    if (!key || options.has(key)) return null;
    options.set(key, v.s);
    pos = v.next;
  }
  return { op, filename: f.s, mode, options };
}

/** Paquet d'une session déjà ouverte → `{ op, block?, data?, code? }` ou `null`. */
export function parseSessionPacket(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
  const op = buf.readUInt16BE(0);
  if (op === OP.ACK && buf.length === 4) return { op, block: buf.readUInt16BE(2) };
  if (op === OP.DATA) return { op, block: buf.readUInt16BE(2), data: buf.subarray(4) };
  if (op === OP.ERROR) return { op, code: buf.readUInt16BE(2) };
  return null;
}

const numeric = (v) => (/^\d{1,10}$/.test(String(v)) ? Number(v) : null);

/**
 * Négociation des options du client, bornée par la configuration du serveur. Retourne `{ ok, accepted, params }` :
 * - `accepted` : options à renvoyer dans l'OACK (vide → pas d'OACK, transfert RFC 1350 classique) ;
 * - `params` : valeurs effectives { blksize, timeoutSec, windowsize, tsize }.
 * Une option inconnue est ignorée (RFC 2347) ; une valeur invalide pour une option connue → option ignorée.
 */
export function negotiate(req, limits, { fileSize = null } = {}) {
  const params = { blksize: 512, timeoutSec: limits.timeoutSec, windowsize: 1, tsize: null };
  const accepted = {};
  const o = req.options;
  const bs = o.has('blksize') ? numeric(o.get('blksize')) : null;
  if (bs !== null && bs >= MIN_BLKSIZE) { params.blksize = Math.min(bs, MAX_BLKSIZE, limits.maxBlksize); accepted.blksize = String(params.blksize); }
  const to = o.has('timeout') ? numeric(o.get('timeout')) : null;
  if (to !== null && to >= 1 && to <= 255) { params.timeoutSec = Math.min(to, 60); accepted.timeout = String(params.timeoutSec); }
  const ws = o.has('windowsize') ? numeric(o.get('windowsize')) : null;
  if (ws !== null && ws >= 1 && ws <= 65535) { params.windowsize = Math.min(ws, limits.maxWindowsize); accepted.windowsize = String(params.windowsize); }
  if (o.has('tsize')) {
    const t = numeric(o.get('tsize'));
    if (req.op === OP.RRQ && t === 0 && fileSize !== null) { params.tsize = fileSize; accepted.tsize = String(fileSize); }
    else if (req.op === OP.WRQ && t !== null) { params.tsize = t; accepted.tsize = String(t); }
  }
  return { accepted, params };
}

/** netascii : LF → CR LF, CR → CR NUL (émission). */
export function toNetascii(buf, state = { cr: false }) {
  const out = [];
  for (const b of buf) {
    if (b === 0x0a) { out.push(0x0d, 0x0a); } else if (b === 0x0d) { out.push(0x0d, 0x00); } else out.push(b);
  }
  return Buffer.from(out);
}

/** netascii → octets locaux (réception) : CR LF → LF, CR NUL → CR. `state.cr` mémorise un CR en fin de bloc. */
export function fromNetascii(buf, state = { cr: false }) {
  const out = [];
  for (const b of buf) {
    if (state.cr) {
      state.cr = false;
      if (b === 0x0a) { out.push(0x0a); continue; }
      if (b === 0x00) { out.push(0x0d); continue; }
      out.push(0x0d);
    }
    if (b === 0x0d) state.cr = true; else out.push(b);
  }
  return Buffer.from(out);
}
