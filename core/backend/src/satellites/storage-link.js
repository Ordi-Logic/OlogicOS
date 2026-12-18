import { Readable, Writable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { StorageError, CODES } from '../storage/errors.js';
import { dec, enc } from './wire.js';

const CHUNK = 256 * 1024; // taille maximale d'un message de données
const READ_WINDOW = 8; // messages de lecture en vol (crédits) : borne la mémoire sans plafonner le débit sur un lien lent
const WRITE_WINDOW = 8;
const OP_TIMEOUT_MS = 60_000;
const code = (c) => (CODES.includes(c) ? c : 'FAILED');

/**
 * Lien de stockage maître → satellite : les opérations d'un pilote de fichiers (`list`, `stat`, `read`, `write`…) s'exécutent sur le
 * satellite (le disque, le partage SMB ou le SFTP du site), le flux de données traverse le canal Socket.io avec contrôle de flux.
 * Seul le maître initie : le satellite ne peut qu'émettre des données pour un flux que le maître a ouvert (`rid` aléatoire).
 */
export function createStorageLink({ getSocket }) {
  const reads = new Map(); // rid -> { satId, push, end, fail }
  const writes = new Map(); // rid -> { satId, fail }

  const socketOf = (satId) => { const s = getSocket(satId); if (!s) throw new StorageError('CONNECT'); return s; };
  async function call(satId, msg) {
    const res = await socketOf(satId).timeout(OP_TIMEOUT_MS).emitWithAck('storageOp', msg).catch(() => { throw new StorageError('TIMEOUT'); });
    if (!res?.ok) throw new StorageError(code(res?.code));
    return res.value === undefined ? undefined : dec(res.value);
  }

  return {
    /** Données d'un flux de lecture, émises par le satellite. */
    attach(socket, satId) {
      socket.on('storageData', (m) => {
        const r = reads.get(m?.rid);
        if (!r || r.satId !== satId) return;
        if (m.error) r.fail(new StorageError(code(m.error)));
        else if (m.end) r.end();
        else if (Buffer.isBuffer(m.buf)) r.push(m.buf);
      });
    },
    /** Lien coupé : les flux en cours de ce satellite échouent proprement. */
    detach(satId) {
      for (const r of reads.values()) if (r.satId === satId) r.fail(new StorageError('CONNECT'));
      for (const w of writes.values()) if (w.satId === satId) w.fail(new StorageError('CONNECT'));
    },
    /** Ouvre le pilote sur le satellite ; retourne ses capacités (la connexion est donc déjà testée). */
    open: (satId, { instanceId, type, config }) => call(satId, { op: 'open', instanceId, type, config: enc(config) }),
    call: (satId, instanceId, op, args) => call(satId, { op, instanceId, args: enc(args) }),

    async read(satId, instanceId, path, opts = {}) {
      const rid = randomUUID(); let outstanding = 0; let done = false;
      const stream = new Readable({
        highWaterMark: CHUNK * READ_WINDOW,
        read() {
          const need = READ_WINDOW - outstanding;
          if (!done && need > 0) { outstanding += need; getSocket(satId)?.emit('storageCredit', { rid, n: need }); }
        },
        destroy(err, cb) { if (!done) { done = true; getSocket(satId)?.emit('storageAbort', { rid }); } reads.delete(rid); cb(err); },
      });
      reads.set(rid, {
        satId, push: (b) => { outstanding--; stream.push(b); },
        end: () => { done = true; reads.delete(rid); stream.push(null); },
        fail: (e) => { done = true; reads.delete(rid); stream.destroy(e); },
      });
      try {
        const r = await call(satId, { op: 'read', rid, instanceId, args: enc([path, { size: opts.size }]) });
        return { stream, size: r?.size ?? null };
      } catch (e) { reads.delete(rid); stream.destroy(); throw e; }
    },

    async write(satId, instanceId, path, { size = null } = {}) {
      const rid = randomUUID(); let failed = null; let inflight = 0; const waiters = []; const pending = new Set();
      const socket = () => socketOf(satId);
      writes.set(rid, { satId, fail: (e) => { failed ??= e; } });
      await call(satId, { op: 'writeOpen', rid, instanceId, args: enc([path, { size }]) }).catch((e) => { writes.delete(rid); throw e; });
      const acquire = () => (inflight < WRITE_WINDOW ? (inflight++, Promise.resolve()) : new Promise((r) => waiters.push(r)));
      const release = () => { const w = waiters.shift(); if (w) w(); else inflight--; };
      return new Writable({
        highWaterMark: CHUNK,
        async write(chunk, _e, cb) {
          try {
            for (let o = 0; o < chunk.length; o += CHUNK) {
              if (failed) throw failed;
              await acquire();
              const p = socket().timeout(OP_TIMEOUT_MS).emitWithAck('storageData', { rid, buf: chunk.subarray(o, o + CHUNK) })
                .then((r) => { if (!r?.ok) failed ??= new StorageError(code(r?.code)); }, () => { failed ??= new StorageError('TIMEOUT'); })
                .finally(() => { release(); pending.delete(p); });
              pending.add(p);
            }
            cb(failed ?? undefined);
          } catch (e) { cb(e instanceof StorageError ? e : new StorageError('CONNECT')); }
        },
        async final(cb) {
          try {
            await Promise.all(pending);
            if (failed) throw failed;
            const r = await socket().timeout(OP_TIMEOUT_MS).emitWithAck('storageEnd', { rid }).catch(() => { throw new StorageError('TIMEOUT'); });
            if (!r?.ok) throw new StorageError(code(r?.code));
            cb();
          } catch (e) { cb(e instanceof StorageError ? e : new StorageError('FAILED')); } finally { writes.delete(rid); }
        },
        destroy(err, cb) { if (err) getSocket(satId)?.emit('storageAbort', { rid }); writes.delete(rid); cb(err); },
      });
    },
  };
}
