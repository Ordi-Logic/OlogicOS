/**
 * Maître secondaire (OLOGICOS_ROLE=secondary) : UN processus qui réunit l'agent satellite (ses services tournent en permanence) et un serveur maître
 * complet, en veille ou actif selon le bail (cluster/master-node.js). Tant que la console ne l'a pas désigné, c'est un simple satellite.
 * La désignation apporte les secrets partagés par le canal TLS épinglé ; ils sont conservés dans `${DATA_DIR}/secrets/secondary.json` (0600).
 * Démarrage, arrêt et changement de rôle du serveur maître ne touchent ni l'agent ni ses services.
 */
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { MongoClient } from 'mongodb';
import { writeSecretFile } from '../bootstrap/autoSecrets.js';
import { ensureDataDir, resolveDataDir } from '../bootstrap/paths.js';
import { resolveModuleRoots } from '../config/module-roots.js';
import { loadConfig } from '../config/env.js';
import { createNode as createRealNode } from '../cluster/create-node.js';
import { scopingSupported } from '../module-loader/scope.js';
import { markSetupCompleted } from '../setup/state.js';
import { checkMasterUrl } from './agent.js';
import { createSatellite } from './runtime.js';
import { readProductVersion } from './version.js';

const HEX64 = /^[0-9a-fA-F]{64}$/;
const file = (dataDir) => path.join(dataDir, 'secrets', 'secondary.json');
const err = (code) => Object.assign(new Error(code), { code });
const str = (v, max, re = null) => (typeof v === 'string' && v.length > 0 && v.length <= max && (!re || re.test(v)) ? v : null);

/** Configuration reçue du maître : validée champ par champ. */
export function parseStandbyConfig(m) {
  const c = {
    nodeId: str(m?.nodeId, 64, /^[\w-]+$/), name: str(m?.name, 60), clusterId: str(m?.clusterId, 64, /^[\w-]+$/), rev: str(m?.rev, 64, /^[0-9a-f]+$/),
    masterKey: str(m?.masterKey, 64, HEX64), jwtSecret: str(m?.jwtSecret, 1000), masterKeyId: str(m?.masterKeyId, 40), oldKeys: typeof m?.oldKeys === 'string' ? m.oldKeys.slice(0, 4000) : '',
    mongoUri: str(m?.mongoUri, 2000, /^mongodb(\+srv)?:\/\//), mongoDb: str(m?.mongoDb, 64), channelUrl: str(m?.channelUrl, 300),
  };
  if (Object.values(c).some((v) => v === null)) throw err('BAD_REQUEST');
  c.channelUrl = checkMasterUrl(c.channelUrl);
  return c;
}

/** La base est joignable depuis ICI et c'est bien celle du maître (une URI `localhost` désignerait une autre base). */
async function checkDatabase({ mongoUri, mongoDb, clusterId }) {
  const client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 5000, connectTimeoutMS: 5000 });
  try {
    await client.connect();
    const doc = await client.db(mongoDb).collection('system_master_lease').findOne({ _id: 'cluster' });
    if (doc?.value !== clusterId) throw err('DB_MISMATCH');
  } catch (e) { throw e.code === 'DB_MISMATCH' ? e : err('MONGO_UNREACHABLE'); } finally { await client.close().catch(() => {}); }
}

export async function startSecondary({ env = process.env, log = console, launch, buildServer, buildSetupServer, buildStandbyServer, createNode = createRealNode, nodeTimings, satelliteOptions = {}, retryMs = 30_000, exit = (c) => process.exit(c) }) {
  if (!scopingSupported()) throw err('NODE_TOO_OLD');
  const dataDir = ensureDataDir(resolveDataDir({ env }));
  const ports = loadConfig(env);
  let cfg = null; try { cfg = parseStandbyConfig(JSON.parse(readFileSync(file(dataDir), 'utf8'))); } catch { /* pas encore désigné */ }
  let server = null; let retry = null; let stopping = false; let queue = Promise.resolve();
  const serial = (fn) => { const p = queue.then(fn); queue = p.catch(() => {}); return p; };

  const sat = createSatellite({
    masterUrl: env.OLOGICOS_MASTER_URL ?? '', enrollToken: env.OLOGICOS_ENROLL_TOKEN ?? '', masterFingerprint: env.OLOGICOS_MASTER_FINGERPRINT ?? '',
    dataDir, version: readProductVersion(), log, env, modulesDir: resolveModuleRoots(env), secondary: true, denyPorts: [ports.port, ports.satellitePort],
    extra: () => ({ master: { capable: true, rev: cfg?.rev ?? null } }), ...satelliteOptions,
  });
  const { agent } = sat;

  async function startServer() {
    clearTimeout(retry);
    if (!cfg || stopping) return;
    const c = cfg;
    try {
      server = await launch({
        env: { ...env, OLOGICOS_ROLE: 'secondary', OLOGICOS_DATA_DIR: dataDir, MASTER_ENCRYPTION_KEY: c.masterKey, MASTER_ENCRYPTION_KEY_ID: c.masterKeyId, OLD_ENCRYPTION_KEYS: c.oldKeys, JWT_SECRET: c.jwtSecret,
          MONGO_URI: c.mongoUri, MONGO_DB: c.mongoDb, OLOGICOS_SATELLITE_PUBLIC_HOST: env.OLOGICOS_SATELLITE_PUBLIC_HOST || new URL(c.channelUrl).hostname },
        log, buildServer, buildSetupServer, buildStandbyServer, exit,
        createNode: (o) => createNode({ ...o, env, timings: nodeTimings, secondary: { nodeId: c.nodeId, name: c.name, channelUrl: c.channelUrl, home: agent.home } }),
        // Devenu maître actif : l'agent se connecte au serveur de ce processus ; ses services continuent.
        onRole: ({ state, app }) => agent.setLocal(state === 'active' && app.satellite ? { url: app.satellite.url, fingerprint: app.satellite.fingerprint } : null),
      });
    } catch (e) {
      agent.setLocal(null);
      log.error?.(`Serveur maître non démarré (${e.message}) ; les services de ce satellite continuent.`);
      if (!stopping) { retry = setTimeout(() => serial(startServer), retryMs); retry.unref?.(); }
    }
  }
  async function stopServer() { clearTimeout(retry); const s = server; server = null; await s?.close(); agent.setLocal(null); }

  agent.handle('standbyConfig', async (msg) => {
    const next = parseStandbyConfig(msg);
    if (cfg?.rev === next.rev && server) return { ok: true };
    await checkDatabase(next);
    writeSecretFile(file(dataDir), JSON.stringify(next));
    markSetupCompleted(dataDir);
    cfg = next;
    agent.beat();
    void serial(async () => { await stopServer(); await startServer(); }); // l'accusé part avant : la bascule de serveur ne retarde pas la console
    return { ok: true };
  });
  agent.handle('standbyRevoke', async () => {
    cfg = null; rmSync(file(dataDir), { force: true });
    void serial(stopServer);
    return { ok: true };
  });

  await sat.updater.init();
  sat.updater.startHealth(() => agent.status.connected);
  if (cfg) await serial(startServer); // avant l'agent : s'il détient encore le bail, il se connecte directement à lui-même
  agent.start();
  log.info?.(cfg ? 'Maître secondaire démarré.' : 'Maître secondaire en attente de désignation (console → Satellites) : fonctionne comme un satellite.');
  return {
    sat, agent, get server() { return server; }, get config() { return cfg; },
    async stop() { stopping = true; await queue; await stopServer(); await sat.stop(); },
  };
}

export async function launchSecondary(opts) {
  const s = await startSecondary(opts);
  let done = false;
  const shutdown = () => { if (done) return; done = true; setTimeout(() => process.exit(0), 12_000).unref(); s.stop().finally(() => process.exit(0)); };
  process.once('SIGTERM', shutdown); process.once('SIGINT', shutdown);
  return s;
}
