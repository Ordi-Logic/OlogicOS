import { createRestConnector } from './rest.js';
import { createSshConnector } from './ssh.js';
import { createTelnetConnector } from './telnet.js';
import { createSnmpConnector } from './snmp.js';
import { createMongoConnector } from './mongo.js';
import { createIpmiConnector } from './ipmi.js';
import { createMssqlConnector } from './mssql.js';
import { createPgConnector } from './pg.js';
import { createMysqlConnector } from './mysql.js';
import { createOracleConnector } from './oracle.js';
import { createNetConnector } from './net.js';
import { createDockerConnector } from './docker.js';
import { createWebsocketConnector } from './websocket.js';
import { createWinrmConnector } from './winrm/index.js';
import { createNutConnector } from './nut.js';
import { createWolConnector } from './wol.js';

export const CONNECTOR_NAMES = ['rest', 'ssh', 'telnet', 'snmp', 'mongo', 'ipmi', 'mssql', 'pg', 'mysql', 'oracle', 'net', 'docker', 'websocket', 'winrm', 'nut', 'wol'];

/** Passerelle mutualisée : un seul jeu de connecteurs (et de pools) partagé par tous les modules. */
export function createConnectors({ log, overrides = {}, options = {} } = {}) {
  const all = {
    rest: createRestConnector(options.restDefaultTimeoutMs ? { defaultTimeoutMs: options.restDefaultTimeoutMs } : {}),
    ssh: createSshConnector({ log, ...(options.sshIdleMs ? { idleMs: options.sshIdleMs } : {}) }),
    telnet: createTelnetConnector(),
    snmp: createSnmpConnector(),
    mongo: createMongoConnector(),
    ipmi: createIpmiConnector(),
    mssql: createMssqlConnector(),
    pg: createPgConnector(),
    mysql: createMysqlConnector(),
    oracle: createOracleConnector(),
    net: createNetConnector(),
    docker: createDockerConnector({ log }),
    websocket: createWebsocketConnector(),
    winrm: createWinrmConnector(),
    nut: createNutConnector(),
    wol: createWolConnector(),
    ...overrides, // tests : substitue un connecteur (ex. net avec boucle locale autorisée)
  };

  return {
    ...all,
    /**
     * Vue restreinte aux connecteurs déclarés dans module.json (moindre privilège).
     * Accéder à un connecteur non déclaré lève une erreur explicite.
     */
    forModule(declared = [], { dockerExec = false } = {}) {
      const allowed = new Set(declared);
      const give = (name) => (name === 'docker' && !dockerExec && all.docker ? { ...all.docker, client: (target) => { const { exec, ...rest } = all.docker.client(target); return rest; } } : all[name]);
      return new Proxy({}, {
        get(_, name) {
          if (typeof name !== 'string' || !CONNECTOR_NAMES.includes(name)) return undefined;
          if (!allowed.has(name)) throw new Error(`Connecteur « ${name} » non déclaré dans module.json (connectors)`);
          return give(name);
        },
        has: (_, name) => allowed.has(name),
        ownKeys: () => [...allowed],
        getOwnPropertyDescriptor: (_, name) => (allowed.has(name) ? { enumerable: true, configurable: true, value: give(name) } : undefined),
      });
    },
    /** Diagnostic des pools (rest/ssh/snmp) : compteurs uniquement, jamais d'hôte ni d'identifiant. */
    stats: () => ({ rest: all.rest.stats?.() ?? null, ssh: all.ssh.stats?.() ?? null, snmp: all.snmp.stats?.() ?? null }),
    async close() {
      await Promise.allSettled(Object.values(all).map((c) => c.close?.()));
    },
  };
}
