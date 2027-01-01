// ONC RPC v2 (RFC 5531) sur TCP, identifiants AUTH_SYS ou AUTH_NONE. Reconnexion paresseuse après une coupure.
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { StorageError, toStorageError } from '../../errors.js';
import { Writer, Reader } from './xdr.js';

const MAX_RECORD = 4 * 1024 * 1024;

export function createRpcClient({ host, port, program, version, auth = null, timeoutMs = 15_000 }) {
  let socket = null;
  let connecting = null;
  let closed = false;
  let xid = randomBytes(4).readUInt32BE();
  const pending = new Map();

  const drop = (s, err) => {
    s.destroy();
    if (socket !== s) return;
    socket = null;
    for (const p of pending.values()) p.reject(err);
    pending.clear();
  };

  const connect = () => connecting ??= new Promise((resolve, reject) => {
    const s = net.connect({ host, port });
    const timer = setTimeout(() => s.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })), timeoutMs);
    let buf = Buffer.alloc(0);
    let fragments = [];
    let size = 0;
    s.once('connect', () => {
      clearTimeout(timer); connecting = null;
      if (closed) { s.destroy(); return reject(new StorageError('ABORTED')); } // fermé pendant l'établissement
      socket = s; resolve(s);
    });
    s.on('error', (e) => { clearTimeout(timer); connecting = null; const err = toStorageError(e); drop(s, err); reject(err); });
    s.on('close', () => { clearTimeout(timer); drop(s, new StorageError('CONNECT')); });
    s.on('data', (chunk) => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      while (buf.length >= 4) {
        const head = buf.readUInt32BE();
        const len = head & 0x7fffffff;
        if (size + len > MAX_RECORD) return drop(s, new StorageError('FAILED'));
        if (buf.length < 4 + len) return;
        fragments.push(buf.subarray(4, 4 + len));
        size += len;
        buf = buf.subarray(4 + len);
        if (!(head & 0x80000000)) continue;
        const record = Buffer.concat(fragments);
        fragments = []; size = 0;
        const p = record.length >= 4 && pending.get(record.readUInt32BE());
        if (p) p.resolve(record);
      }
    });
  });

  const credentials = (w) => {
    if (!auth) return w.u32(0).u32(0);
    return w.u32(1).opaque(new Writer().u32(0).str('ologicos').u32(auth.uid).u32(auth.gid).u32(0).build());
  };

  async function call(proc, args = Buffer.alloc(0)) {
    if (closed) throw new StorageError('ABORTED');
    const s = socket ?? await connect();
    xid = (xid + 1) >>> 0;
    const id = xid;
    const w = new Writer().u32(id).u32(0).u32(2).u32(program).u32(version).u32(proc);
    credentials(w).u32(0).u32(0);
    const body = Buffer.concat([w.build(), args]);
    const mark = Buffer.alloc(4);
    mark.writeUInt32BE((0x80000000 | body.length) >>> 0);
    const record = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new StorageError('TIMEOUT')); drop(s, new StorageError('TIMEOUT')); }, timeoutMs);
      pending.set(id, {
        resolve: (v) => { clearTimeout(timer); pending.delete(id); resolve(v); },
        reject: (e) => { clearTimeout(timer); pending.delete(id); reject(e); },
      });
      s.write(Buffer.concat([mark, body]));
    });
    const r = new Reader(record);
    r.u32();
    if (r.u32() !== 1) throw new StorageError('FAILED');
    if (r.u32() !== 0) throw new StorageError(r.u32() === 1 ? 'AUTH' : 'UNSUPPORTED'); // MSG_DENIED
    r.u32(); r.opaque(); // vérificateur
    const stat = r.u32();
    if (stat !== 0) throw new StorageError(stat <= 3 ? 'UNSUPPORTED' : 'FAILED'); // programme, version ou procédure absents
    return r;
  }

  return {
    call,
    close() { closed = true; if (socket) drop(socket, new StorageError('ABORTED')); },
  };
}
