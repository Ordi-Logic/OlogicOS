import { ensureDataDir, resolveDataDir } from '../bootstrap/paths.js';
import { resolveModuleRoots } from '../config/module-roots.js';
import { createSatelliteAgent } from './agent.js';
import { createModuleHost } from './module-host.js';
import { enc } from '../satellites/wire.js';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { readProductVersion } from './version.js';
import { createSelfUpdater } from './self-update.js';

/** Assemble agent + hôte de modules (sans démarrer la connexion) : partagé par le démarrage réel et les tests. */
export function createSatellite({ masterUrl, enrollToken = '', dataDir, version = null, log = console, masterFingerprint = '', modulesDir, env = process.env, heartbeatMs, selfUpdateOptions = null, extra, retry, secondary = false, denyPorts = [] }) {
  const agent = createSatelliteAgent({ masterUrl, enrollToken, dataDir, version, log, masterFingerprint, ...(heartbeatMs ? { heartbeatMs } : {}), ...(extra ? { extra } : {}), ...(retry ? { retry } : {}) });
  const host = createModuleHost({ modulesDir, send: agent.send, call: agent.call, log, env, spoolFile: path.join(dataDir, 'spool', 'db.jsonl'), dataDir, denyPorts, scope: secondary ? 'satellite' : null }); // secondaire : exemplaire des modules distinct de celui du serveur maître
  agent.onConnected(() => host.drainSpool());
  // Libère ce qui a été déplacé, désactivé ou supprimé pendant la coupure (un maître plus ancien ne répond pas : rien n'est libéré).
  agent.onConnected(async () => {
    const held = host.held();
    if (!held.length) return;
    const r = await agent.call('reconcile', { held });
    for (const g of r?.ok ? r.gone : []) await host.instanceGone(g).catch((e) => log.warn?.(`Libération d'instance incomplète (${g.moduleId}) : ${e.message}`));
  });
  agent.handle('runJob', async (msg) => ({ ok: true, result: enc(await host.runJob(msg)) }));
  agent.handle('callTool', async (msg) => ({ ok: true, result: enc(await host.callTool(msg)) }));
  agent.handle('clientMessage', async (msg) => ({ ok: true, result: enc(await host.clientMessage(msg) ?? {}) }));
  agent.handle('socketGone', async (msg) => { host.socketGone(msg); return { ok: true }; });
  agent.onDisconnected(() => host.linkDown());
  // Pilotes de fichiers (stockage d'une instance déléguée) : le maître initie, le satellite exécute sur le site.
  agent.handle('storageOp', (msg) => host.storage.op(msg));
  agent.handle('storageData', (msg) => host.storage.data(msg));
  agent.handle('storageEnd', (msg) => host.storage.end(msg));
  agent.handle('storageCredit', async (msg) => { host.storage.credit(msg); return { ok: true }; });
  agent.handle('storageAbort', async (msg) => { host.storage.abort(msg); return { ok: true }; });
  agent.handle('httpRelay', (msg) => host.httpRelay(msg));
  agent.handle('httpChunk', async (msg) => host.httpChunk(msg ?? {}));
  agent.handle('instanceGone', async (msg) => { await host.instanceGone(msg); return { ok: true }; });
  // Mise à jour pilotée par le maître (le maître choisit un tag, le satellite télécharge et vérifie lui-même la release officielle).
  const updater = createSelfUpdater({ dataDir, env, log, send: agent.send, version, frontend: secondary, isLinked: () => agent.status.connected, ...(selfUpdateOptions ? { options: selfUpdateOptions } : {}) });
  agent.handle('selfUpdate', async (msg) => { const r = await updater.apply(msg?.tag); return { ok: true, result: { tag: r.tag, version: r.version } }; });
  agent.onConnected(() => updater.resend());
  agent.handle('modulesSync', async (msg) => { await updater.syncModules(msg); return { ok: true }; });
  agent.onConnected(() => updater.announce());
  return { agent, host, updater, stop: async () => { updater.stop(); agent.stop(); await host.close(); } };
}

/** Démarre le satellite (OLOGICOS_ROLE=satellite) : agent + modules, pas de MongoDB, pas de serveur HTTP. */
export async function launchSatellite({ env = process.env, log = console } = {}) {
  const dataDir = ensureDataDir(resolveDataDir({ env }));
  const sat = createSatellite({
    masterUrl: env.OLOGICOS_MASTER_URL ?? '', enrollToken: env.OLOGICOS_ENROLL_TOKEN ?? '', dataDir, version: readProductVersion(), log,
    masterFingerprint: env.OLOGICOS_MASTER_FINGERPRINT ?? '', env,
    modulesDir: resolveModuleRoots(env),
  });
  await sat.updater.init();
  sat.updater.startHealth(() => sat.agent.status.connected);
  sat.agent.start();
  log.info?.('OlogicOS satellite démarré (connexion sortante vers le maître, aucun port ouvert).');
  const shutdown = () => { sat.stop().finally(() => process.exit(0)); };
  process.once('SIGTERM', shutdown); process.once('SIGINT', shutdown);
  return sat.agent;
}
