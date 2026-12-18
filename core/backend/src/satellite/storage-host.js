import { PassThrough } from 'node:stream';
import { DRIVER_LOADERS } from '../storage/drivers/index.js';
import { StorageError, toStorageError } from '../storage/errors.js';
import { createStorageService } from '../storage/service.js';
import { createMemoryAccessRepo } from '../storage/access.js';
import { dec, enc } from '../satellites/wire.js';

const CHUNK = 256 * 1024;
const OPS = new Set(['list', 'stat', 'mkdir', 'rename', 'remove']);
const clientCode = (e) => toStorageError(e).code;

/**
 * Hôte de pilotes de fichiers du satellite : exécute pour le maître les opérations d'un pilote (`storage/remote-driver.js`) sur le site.
 * Le pilote est créé depuis la configuration envoyée par le maître (mémoire uniquement) et réutilisé quelques secondes ; `gridfs` et
 * `google-drive` (qui dépendent du maître) sont refusés. Aucun chemin ni secret dans les erreurs : codes génériques.
 */
export function createStorageHost({ dataDir, send, loaders = DRIVER_LOADERS, idleMs = 30_000 }) {
  const pool = new Map(); // instanceId -> { key, driver, timer }
  const reads = new Map(); // rid -> { source, credits, flow() }
  const writes = new Map(); // rid -> { pass, done, error }

  const touch = (id) => {
    const e = pool.get(id); if (!e) return;
    clearTimeout(e.timer);
    e.timer = setTimeout(() => { pool.delete(id); e.driver.close?.().catch?.(() => {}); }, idleMs); e.timer.unref?.();
  };
  async function open(instanceId, type, config) {
    const key = JSON.stringify([type, config]);
    const cur = pool.get(instanceId);
    if (cur?.key === key) { touch(instanceId); return cur.driver; }
    if (cur) { clearTimeout(cur.timer); pool.delete(instanceId); cur.driver.close?.().catch?.(() => {}); }
    if (!['local', 'sftp', 'ftp', 'smb', 'nfs', 'webdav', 's3'].includes(type) || !Object.hasOwn(loaders, type)) throw new StorageError('UNSUPPORTED');
    let driver;
    try { driver = await (await loaders[type]()).create(config, { dataDir, scopeInstanceId: null }); } catch (e) { throw toStorageError(e); }
    pool.set(instanceId, { key, driver, timer: null }); touch(instanceId);
    return driver;
  }
  const driverOf = (instanceId) => { const e = pool.get(String(instanceId)); if (!e) throw new StorageError('CONNECT'); touch(String(instanceId)); return e.driver; };
  const fail = (e) => ({ ok: false, code: clientCode(e) });

  function startRead(rid, source) {
    const r = { source, credits: 0, ended: false };
    const flow = () => {
      while (r.credits > 0 && !r.ended) {
        const chunk = source.read(CHUNK);
        if (chunk === null) return;
        r.credits--; send('storageData', { rid, buf: chunk });
      }
    };
    r.flow = flow;
    source.on('readable', flow);
    source.on('end', () => { r.ended = true; send('storageData', { rid, end: true }); reads.delete(rid); });
    source.on('error', (e) => { r.ended = true; send('storageData', { rid, error: clientCode(e) }); reads.delete(rid); });
    reads.set(rid, r);
  }

  return {
    /** `storageOp` du maître : ouverture du pilote, opération unaire, début de lecture ou d'écriture. */
    async op({ op, instanceId, rid, type, config, args }) {
      try {
        const id = String(instanceId);
        if (op === 'open') { const d = await open(id, String(type), dec(config)); return { ok: true, value: enc(d.capabilities) }; }
        const driver = driverOf(id);
        const a = args ? dec(args) : [];
        if (OPS.has(op)) return { ok: true, value: enc((await driver[op](...a)) ?? null) };
        if (op === 'read') {
          const { stream, size } = await driver.read(a[0], {});
          startRead(String(rid), stream);
          return { ok: true, value: enc({ size }) };
        }
        if (op === 'writeOpen') {
          const w = { pass: new PassThrough(), error: null };
          w.pass.on('error', () => {});
          w.done = driver.write(a[0], w.pass, { size: a[1]?.size ?? null }).catch((e) => { w.error = e; w.pass.destroy(); });
          writes.set(String(rid), w);
          return { ok: true };
        }
        return { ok: false, code: 'INVALID_INPUT' };
      } catch (e) { return fail(e); }
    },
    /** Crédits de lecture accordés par le maître. */
    credit({ rid, n }) { const r = reads.get(String(rid)); if (r && Number.isInteger(n) && n > 0 && n <= 64) { r.credits += n; r.flow(); } },
    /** Données d'écriture : l'écriture dans le flux a lieu AVANT tout `await` (l'ordre d'arrivée est l'ordre du fichier). */
    data({ rid, buf }) {
      const w = writes.get(String(rid));
      if (!w || !Buffer.isBuffer(buf)) return Promise.resolve({ ok: false, code: 'FAILED' });
      if (w.error) return Promise.resolve(fail(w.error));
      return new Promise((resolve) => { w.pass.write(buf, (err) => resolve(err ? fail(w.error ?? err) : { ok: true })); });
    },
    async end({ rid }) {
      const w = writes.get(String(rid)); writes.delete(String(rid));
      if (!w) return { ok: false, code: 'FAILED' };
      w.pass.end(); await w.done;
      return w.error ? fail(w.error) : { ok: true };
    },
    abort({ rid }) {
      const r = reads.get(String(rid)); if (r) { r.source.destroy(); reads.delete(String(rid)); }
      const w = writes.get(String(rid)); if (w) { w.error ??= new StorageError('ABORTED'); w.pass.destroy(); writes.delete(String(rid)); }
    },
    /** Lien coupé : plus personne n'attend ces flux. */
    linkDown() { for (const rid of [...reads.keys(), ...writes.keys()]) this.abort({ rid }); },
    /** `ctx.storage` des modules sur le satellite : seul `test()` (test d'une configuration depuis le site) a un sens, aucune source n'y est listée. */
    service: createStorageService({
      registry: new Map(), instances: { list: async () => [], getDecrypted: async () => { throw new Error('UNAVAILABLE_ON_SATELLITE'); } },
      accessRepo: createMemoryAccessRepo(), deps: { dataDir }, loaders, log: {},
    }),
    async close() { this.linkDown(); for (const e of pool.values()) { clearTimeout(e.timer); await e.driver.close?.().catch?.(() => {}); } pool.clear(); },
  };
}
