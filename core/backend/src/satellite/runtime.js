import { ensureDataDir, resolveDataDir } from '../bootstrap/paths.js';
import { createSatelliteAgent } from './agent.js';
import { createModuleHost } from './module-host.js';
import { enc } from '../satellites/wire.js';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { readProductVersion } from './version.js';

/** Assemble agent + hôte de modules (sans démarrer la connexion) : partagé par le démarrage réel et les tests. */
export function createSatellite({ masterUrl, enrollToken = '', dataDir, version = null, log = console, insecure = false, modulesDir, env = process.env, heartbeatMs }) {
  const agent = createSatelliteAgent({ masterUrl, enrollToken, dataDir, version, log, insecure, ...(heartbeatMs ? { heartbeatMs } : {}) });
  const host = createModuleHost({ modulesDir, send: agent.send, call: agent.call, log, env, spoolFile: path.join(dataDir, 'spool', 'db.jsonl') });
  agent.onConnected(() => host.drainSpool());
  agent.handle('runJob', async (msg) => ({ ok: true, result: enc(await host.runJob(msg)) }));
  agent.handle('callTool', async (msg) => ({ ok: true, result: enc(await host.callTool(msg)) }));
  agent.handle('httpRelay', (msg) => host.httpRelay(msg));
  agent.handle('instanceGone', async (msg) => { await host.instanceGone(msg); return { ok: true }; });
  return { agent, host, stop: async () => { agent.stop(); await host.close(); } };
}

/** Démarre le satellite (OLOGICOS_ROLE=satellite) : agent + modules, pas de MongoDB, pas de serveur HTTP. */
export async function launchSatellite({ env = process.env, log = console } = {}) {
  const dataDir = ensureDataDir(resolveDataDir({ env }));
  const sat = createSatellite({
    masterUrl: env.OLOGICOS_MASTER_URL ?? '', enrollToken: env.OLOGICOS_ENROLL_TOKEN ?? '', dataDir, version: readProductVersion(), log,
    insecure: env.OLOGICOS_SATELLITE_INSECURE === '1', env,
    modulesDir: env.MODULES_DIR ?? fileURLToPath(new URL('../../../../modules', import.meta.url)),
  });
  sat.agent.start();
  log.info?.('OlogicOS satellite démarré (connexion sortante vers le maître, aucun port ouvert).');
  const shutdown = () => { sat.stop().finally(() => process.exit(0)); };
  process.once('SIGTERM', shutdown); process.once('SIGINT', shutdown);
  return sat.agent;
}
