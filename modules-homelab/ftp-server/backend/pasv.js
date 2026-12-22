import { randomInt } from 'node:crypto';

const stripV6 = (ip) => String(ip ?? '').replace(/^::ffff:/i, '');
const WAIT_DEFAULT_MS = 30_000;

/**
 * Pool de ports passifs d'une instance. Aucun socket ici : chaque port est lié à la demande par `ctx.listeners.bindTcp`
 * (propriétaire `<instance>:pasv:<port>`, un seul propriétaire par port côté cœur) et libéré dès que la connexion de données
 * est acceptée (ou au délai). Une réservation n'accepte qu'UNE connexion, et seulement depuis l'IP de la session de contrôle.
 */
export function createPasvPool(ctx, instanceId) {
  const used = new Set();
  let range = { min: 50000, max: 50100, bindAddress: '0.0.0.0', host: null };
  const reservations = new Set();
  const owner = (port) => `${instanceId}:pasv:${port}`;

  async function release(port) {
    used.delete(port);
    await ctx.listeners.unbindTcp(owner(port)).catch(() => {});
  }

  return {
    configure(r) { range = { ...range, ...r }; },
    /** Ports occupés par des transferts en cours. */
    get active() { return used.size; },
    /** Réserve un port passif pour `clientIp`. `null` si la plage est saturée ou refusée par le cœur. */
    async open(clientIp) {
      const total = range.max - range.min + 1;
      if (used.size >= total) return null;
      const want = stripV6(clientIp);
      for (let attempt = 0; attempt < 12; attempt++) {
        const port = range.min + randomInt(total);
        if (used.has(port)) continue;
        used.add(port);
        let claimed = false; let timer = null; let settle; let fail;
        const arrived = new Promise((res, rej) => { settle = res; fail = rej; });
        arrived.catch(() => {});
        let sockGot = null;
        try {
          const st = await ctx.listeners.bindTcp(owner(port), {
            port, bindAddress: range.bindAddress,
            handler: (socket, info) => {
              if (claimed || stripV6(info.clientIp) !== want) { socket.destroy(); return; }
              claimed = true; sockGot = socket; settle(socket);
            },
          });
          if (!st?.tcp?.listening) { await release(port); continue; }
        } catch { await release(port); continue; }
        let closed = false;
        const r = {
          port, host: range.host,
          accept(ms = WAIT_DEFAULT_MS) {
            timer = setTimeout(() => fail(Object.assign(new Error('TIMEOUT'), { code: 'TIMEOUT' })), ms);
            timer.unref?.();
            return arrived.finally(() => clearTimeout(timer));
          },
          close() {
            if (closed) return; closed = true; clearTimeout(timer); reservations.delete(r);
            fail(Object.assign(new Error('CLOSED'), { code: 'CLOSED' }));
            if (!claimed) sockGot?.destroy();
            release(port);
          },
        };
        reservations.add(r);
        return r;
      }
      return null;
    },
    async closeAll() { for (const r of [...reservations]) r.close(); },
  };
}
