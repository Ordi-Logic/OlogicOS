// ONC RPC v2 (RFC 5531) côté serveur, TCP seulement (record marking), AUTH_NONE et AUTH_SYS. Traitement sériel par connexion.
import { Reader, Writer, XdrError } from './xdr.js';

export const ACCEPT = { SUCCESS: 0, PROG_UNAVAIL: 1, PROG_MISMATCH: 2, PROC_UNAVAIL: 3, GARBAGE_ARGS: 4, SYSTEM_ERR: 5 };
const MAX_RECORD = 2 * 1024 * 1024; // un WRITE de 1 Mio + en-têtes
const MAX_QUEUE = 64;

export class RpcError extends Error { constructor(stat) { super(`RPC_${stat}`); this.stat = stat; } }

/** AUTH_SYS : { flavor: 1, uid, gid, gids }. Autre : { flavor: 0 }. `null` = flavor non pris en charge. */
function parseCred(r) {
  const flavor = r.u32();
  const body = r.opaque(400);
  if (flavor === 0) return { flavor: 0, uid: null, gid: null, gids: [] };
  if (flavor !== 1) return null;
  const c = new Reader(body);
  c.u32(); c.str(255);
  const uid = c.u32(); const gid = c.u32();
  const n = c.u32();
  if (n > 16) throw new XdrError();
  const gids = []; for (let i = 0; i < n; i++) gids.push(c.u32());
  return { flavor: 1, uid, gid, gids };
}

const header = (xid) => new Writer().u32(xid).u32(1);
const accepted = (xid, stat, body = Buffer.alloc(0), extra = null) => {
  const w = header(xid).u32(0).u32(0).u32(0).u32(stat);
  if (extra) w.u32(extra[0]).u32(extra[1]);
  return Buffer.concat([w.build(), body]);
};
const denied = (xid, authStat) => header(xid).u32(1).u32(1).u32(authStat).build();

/**
 * Sert une connexion. `programs` : Map(numéro → { versions: [min, max], call(proc, args: Reader, { cred, version }) → Promise<Buffer> }).
 * Un `RpcError` levé par `call` produit la réponse RPC correspondante ; toute autre exception = SYSTEM_ERR (jamais de détail renvoyé).
 */
export function serveRpc(socket, programs, { onError = () => {} } = {}) {
  let buf = Buffer.alloc(0);
  let frags = []; let size = 0;
  const queue = [];
  let busy = false;

  const send = (body) => {
    if (socket.destroyed) return;
    const mark = Buffer.alloc(4);
    mark.writeUInt32BE((0x80000000 | body.length) >>> 0);
    socket.write(Buffer.concat([mark, body]));
  };

  async function handle(record) {
    let xid = 0;
    try {
      const r = new Reader(record);
      xid = r.u32();
      if (r.u32() !== 0) return; // pas un appel
      if (r.u32() !== 2) return send(header(xid).u32(1).u32(0).u32(2).u32(2).build()); // MSG_DENIED / RPC_MISMATCH (2..2)
      const prog = r.u32(); const vers = r.u32(); const proc = r.u32();
      const cred = parseCred(r);
      r.u32(); r.opaque(400); // vérificateur ignoré
      if (!cred) return send(denied(xid, 1)); // AUTH_BADCRED
      const p = programs.get(prog);
      if (!p) return send(accepted(xid, ACCEPT.PROG_UNAVAIL));
      if (vers < p.versions[0] || vers > p.versions[1]) return send(accepted(xid, ACCEPT.PROG_MISMATCH, Buffer.alloc(0), p.versions));
      try {
        send(accepted(xid, ACCEPT.SUCCESS, await p.call(proc, r, { cred, version: vers })));
      } catch (e) {
        if (e instanceof RpcError) send(accepted(xid, e.stat));
        else if (e instanceof XdrError) send(accepted(xid, ACCEPT.GARBAGE_ARGS));
        else { onError(e); send(accepted(xid, ACCEPT.SYSTEM_ERR)); }
      }
    } catch (e) {
      if (e instanceof XdrError) { if (xid) send(accepted(xid, ACCEPT.GARBAGE_ARGS)); } else onError(e);
    }
  }

  async function pump() {
    if (busy) return;
    busy = true;
    try { while (queue.length && !socket.destroyed) await handle(queue.shift()); } finally { busy = false; }
  }

  socket.on('data', (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    while (buf.length >= 4) {
      const head = buf.readUInt32BE();
      const len = head & 0x7fffffff;
      if (size + len > MAX_RECORD) { socket.destroy(); return; }
      if (buf.length < 4 + len) return;
      frags.push(buf.subarray(4, 4 + len)); size += len;
      buf = buf.subarray(4 + len);
      if (!(head & 0x80000000)) continue;
      const record = Buffer.concat(frags); frags = []; size = 0;
      if (queue.length >= MAX_QUEUE) { socket.destroy(); return; }
      queue.push(record);
    }
    pump();
  });
  socket.on('error', () => {});
}
