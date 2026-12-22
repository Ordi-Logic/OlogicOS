import { Writer } from './xdr.js';
import { RpcError, ACCEPT } from './rpc-server.js';

export const PORTMAP_PROGRAM = 100000;
const PROT_TCP = 6;

/** Portmapper v2 (TCP) : GETPORT et DUMP pour MOUNT v3 et NFS v3 seulement. `ports()` → { nfs, mount } (0 = absent). */
export function portmapProgram({ ports }) {
  const table = () => { const p = ports(); return [[100003, 3, p.nfs], [100005, 3, p.mount]].filter(([, , port]) => port > 0); };
  return {
    versions: [2, 2],
    async call(proc, r) {
      switch (proc) {
        case 0: return Buffer.alloc(0);
        case 3: { // GETPORT
          const prog = r.u32(); const vers = r.u32(); const prot = r.u32(); r.u32();
          const hit = prot === PROT_TCP ? table().find(([pg, v]) => pg === prog && v === vers) : null;
          return new Writer().u32(hit ? hit[2] : 0).build();
        }
        case 4: { // DUMP
          const w = new Writer();
          for (const [pg, v, port] of table()) w.bool(true).u32(pg).u32(v).u32(PROT_TCP).u32(port);
          return w.bool(false).build();
        }
        default: throw new RpcError(ACCEPT.PROC_UNAVAIL);
      }
    },
  };
}
