import { createRoutes } from './routes.js';
import * as jobs from './jobs.js';
import * as mcp from './mcp.js';
import { initManager } from './sessionManager.js';

// ctx = { moduleId, router, connectors, db, events, scheduler, crypto, logger, getInstance, federation, realtime }
export async function register(ctx) {
  const m = initManager(ctx);
  // Messages Socket.io client → serveur (JWT du handshake) : le gestionnaire revérifie rôle et propriété de session.
  ctx.realtime.onClientMessage('ssh-bastion.open', (c, p) => m.open(c, p));
  ctx.realtime.onClientMessage('ssh-bastion.input', async (c, p) => m.input(c, p));
  ctx.realtime.onClientMessage('ssh-bastion.resize', async (c, p) => m.resize(c, p));
  ctx.realtime.onClientMessage('ssh-bastion.close', (c, p) => m.close(c, p));
  ctx.realtime.onSocketDisconnect(({ socketId }) => { m.closeSocket(socketId); });
  await createRoutes(ctx);
  return { jobs, mcp };
}
