/** Assemble le nœud maître réel : connexion MongoDB dédiée (jamais celle du serveur, fermée à chaque changement de rôle), identité et description. */
import { existsSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { MongoClient } from 'mongodb';
import { writeSecretFile } from '../bootstrap/autoSecrets.js';
import { readProductVersion } from '../satellite/version.js';
import { ensureSatelliteCert } from '../satellites/tls.js';
import { createMongoLeaseStore } from './master-lease.js';
import { createMasterNode, secretsCheck } from './master-node.js';

/** Identité stable du maître principal (`${DATA_DIR}/secrets/node-id`) : un redémarrage reprend son propre bail. */
export function nodeIdOf(dataDir) {
  const file = path.join(dataDir, 'secrets', 'node-id');
  try { const id = readFileSync(file, 'utf8').trim(); if (/^[\w-]{8,64}$/.test(id)) return id; } catch { /* premier démarrage */ }
  const id = `primary-${randomUUID()}`;
  writeSecretFile(file, `${id}\n`);
  return id;
}

const portFree = (port, host) => new Promise((resolve) => { const s = net.createServer(); s.once('error', () => resolve(false)); s.listen({ port, host }, () => s.close(() => resolve(true))); });

/** Identifiants des modules présents (lecture de noms de dossiers seulement : appelé toutes les 10 s). */
async function moduleIds(roots) {
  const { readdir } = await import('node:fs/promises');
  const out = new Set();
  for (const root of [roots].flat()) for (const d of await readdir(root, { withFileTypes: true }).catch(() => [])) if (d.isDirectory() && !/^[_.]/.test(d.name) && existsSync(path.join(root, d.name, 'module.json'))) out.add(d.name);
  return [...out].sort();
}

/**
 * @param {object} o
 * @param {object} [o.secondary]  satellite désigné maître secondaire : `{ nodeId, name, channelUrl, home }` ; absent = maître principal
 */
export async function createNode({ config, dataDir, secondary = null, env = process.env, log = console, timings, version = readProductVersion() }) {
  const client = new MongoClient(config.mongoUri, { serverSelectionTimeoutMS: 4000, connectTimeoutMS: 4000, socketTimeoutMS: 8000, maxPoolSize: 4, appName: 'ologicos-master-lease' });
  await client.connect();
  const { fingerprint } = ensureSatelliteCert({ dataDir, certPath: config.satelliteTlsCert, keyPath: config.satelliteTlsKey, publicHost: config.satellitePublicHost });
  const publicPort = Number(env.OLOGICOS_SATELLITE_PUBLISH_PORT) || config.satellitePort;
  const channelUrl = secondary?.channelUrl ?? (config.satellitePublicHost ? `https://${config.satellitePublicHost}:${publicPort}` : null);
  let portAt = -Infinity; let portOk = true; let node = null;
  node = createMasterNode({
    store: createMongoLeaseStore(client.db(config.mongoDb)), id: secondary?.nodeId ?? nodeIdOf(dataDir), kind: secondary ? 'secondary' : 'primary', name: secondary?.name ?? os.hostname(),
    version, check: secretsCheck(config), homeTarget: secondary?.home ?? null, log, timings,
    describe: async () => {
      if (node?.state === 'standby' && performance.now() - portAt > 60_000) { portAt = performance.now(); portOk = await portFree(config.satellitePort, config.satelliteHost); }
      return {
        modules: await moduleIds(config.modulesDir), channelUrl, fingerprint,
        warnings: [...(existsSync(path.join(config.frontendDir || '/nonexistent', 'index.html')) ? [] : ['FRONTEND_MISSING']), ...(portOk ? [] : ['CHANNEL_PORT_BUSY'])],
      };
    },
  });
  const stop = node.stop;
  node.stop = async () => { await stop(); await client.close().catch(() => {}); };
  return node;
}
