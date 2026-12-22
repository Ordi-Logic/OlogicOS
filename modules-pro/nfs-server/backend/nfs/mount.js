import { Writer } from './xdr.js';
import { RpcError, ACCEPT } from './rpc-server.js';

export const MOUNT_PROGRAM = 100005;
const MNT3ERR = { PERM: 1, NOENT: 2, IO: 5, ACCES: 13, NOTDIR: 20, INVAL: 22, SERVERFAULT: 10006 };

/**
 * Programme MOUNT v3. `exports()` → [{ name }], `authorize(ip, cred, name)` → null | { level, … }, `handleOf(idx)` → handle de la racine.
 * Seul le chemin exact `/nom` d'un export est montable (jamais un sous-chemin) ; un export refusé à cette IP est invisible dans EXPORT.
 */
export function mountProgram({ ip, exports, authorize, handleOf, log = {} }) {
  const find = (path) => {
    const clean = String(path).replace(/\/+$/, '').replace(/^\/+/, '');
    return exports().findIndex((e) => e.name === clean);
  };
  return {
    versions: [3, 3],
    async call(proc, r, { cred }) {
      switch (proc) {
        case 0: return Buffer.alloc(0); // NULL
        case 1: { // MNT
          const path = r.str(1024);
          const idx = find(path);
          if (idx < 0) return new Writer().u32(MNT3ERR.NOENT).build();
          let p = null;
          try { p = await authorize(ip, cred, exports()[idx].name); } catch (e) { log.warn?.({ code: typeof e?.code === 'string' ? e.code : 'IO' }, 'nfs mount failed'); return new Writer().u32(MNT3ERR.IO).build(); }
          if (!p || p.level === 'none') return new Writer().u32(MNT3ERR.ACCES).build();
          return new Writer().u32(0).opaque(handleOf(idx)).u32(1).u32(1).build(); // AUTH_SYS
        }
        case 2: return new Writer().bool(false).build(); // DUMP : on ne tient pas de table de montages
        case 3: case 4: return Buffer.alloc(0); // UMNT / UMNTALL
        case 5: { // EXPORT : seulement les exports visibles pour cette IP
          const w = new Writer();
          const list = exports();
          for (let i = 0; i < list.length; i++) {
            let p = null;
            try { p = await authorize(ip, cred, list[i].name); } catch { p = null; }
            if (p && p.level !== 'none') w.bool(true).str(`/${list[i].name}`).bool(false);
          }
          return w.bool(false).build();
        }
        default: throw new RpcError(ACCEPT.PROC_UNAVAIL);
      }
    },
  };
}
