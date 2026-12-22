import { serveRpc } from './rpc-server.js';
import { createNfsEngine, NFS_PROGRAM } from './nfs3.js';
import { mountProgram, MOUNT_PROGRAM } from './mount.js';
import { portmapProgram, PORTMAP_PROGRAM } from './portmap.js';

export { NFS_PROGRAM, MOUNT_PROGRAM, PORTMAP_PROGRAM };

/**
 * Serveur NFSv3 d'une instance : NFS + MOUNT sur le même port TCP (un seul port suffit à `mount -o port=…,mountport=…`) et, en option,
 * un portmapper sur un autre port. Le moteur ne connaît ni `ctx` ni le cœur (voir `createNfsEngine`).
 *   attach(socket, ip)        : sert une connexion NFS/MOUNT
 *   attachPortmap(socket, ip) : sert une connexion portmapper
 */
export function createNfsServer({ secret, exports, authorize, tmpDir, maxFileBytes, hooks, log, ports }) {
  const engine = createNfsEngine({ secret, exports, authorize, tmpDir, maxFileBytes, hooks, log });
  const onError = (e) => log?.warn?.({ code: typeof e?.code === 'string' ? e.code : 'IO' }, 'nfs rpc error');
  return {
    engine,
    attach(socket, ip) {
      const programs = new Map([
        [NFS_PROGRAM, engine.program(ip)],
        [MOUNT_PROGRAM, mountProgram({ ip, exports, authorize, handleOf: (idx) => engine.handles.encode(idx, exports()[idx].name, ''), log })],
      ]);
      serveRpc(socket, programs, { onError });
    },
    attachPortmap(socket) { serveRpc(socket, new Map([[PORTMAP_PROGRAM, portmapProgram({ ports })]]), { onError }); },
    flushAll: () => engine.flushAll(),
    dropAll: () => engine.dropAll(),
  };
}
