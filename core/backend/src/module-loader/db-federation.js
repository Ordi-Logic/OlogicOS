const DEFAULT_PORT = { postgres: 5432, mysql: 3306, mssql: 1433, oracle: 1521 };
const ENGINES = new Set(['postgres', 'mongodb', 'mysql', 'mssql', 'oracle']);

/** Fédération de bases de données : seuls les modules qui déclarent `federation.database` (opt-in) exposent leurs instances comme magasins de données pour un autre module ; aucun nom codé en dur. */
export function createDbFederation({ registry, listInstances, getInstanceAny }) {
  const sources = () => [...registry.values()].filter((e) => e.status === 'loaded' && ENGINES.has(e.manifest.federation?.database?.engine));
  return {
    /** Bases disponibles (sans secret) : [{ sourceModule, sourceInstanceId, name, engine, host, port }]. */
    async list({ engine } = {}) {
      const out = [];
      for (const e of sources()) {
        const m = e.manifest.federation.database;
        if (engine && m.engine !== engine) continue;
        for (const inst of await listInstances({ moduleId: e.moduleId })) {
          if (inst.enabled === false) continue;
          const c = inst.config ?? {};
          if (m.engine !== 'mongodb' && !(c[m.hostKey] && c[m.usernameKey])) continue;
          if (m.engine === 'mongodb' && !c[m.uriKey]) continue;
          out.push({ sourceModule: e.moduleId, sourceInstanceId: inst.id, name: inst.name, engine: m.engine, host: m.engine === 'mongodb' ? null : String(c[m.hostKey]), port: m.engine === 'mongodb' ? null : (Number(c[m.portKey]) || DEFAULT_PORT[m.engine]) });
        }
      }
      return out;
    },
    /** Identifiants déchiffrés : BACKEND UNIQUEMENT, ne jamais les renvoyer au navigateur, les journaliser ni les placer dans un événement. */
    async resolve(sourceInstanceId) {
      const inst = await getInstanceAny(sourceInstanceId);
      const src = sources().find((e) => e.moduleId === inst.moduleId);
      if (!src) throw Object.assign(new Error('Module source non fédéré'), { statusCode: 404 });
      const m = src.manifest.federation.database;
      const c = inst.config ?? {};
      if (m.engine === 'mongodb') return { engine: 'mongodb', name: inst.name, uri: c[m.uriKey], tls: m.tlsKey ? c[m.tlsKey] === true : false };
      const num = Number(c[m.portKey]);
      const port = Number.isInteger(num) && num > 0 ? num : DEFAULT_PORT[m.engine];
      if (m.engine === 'mysql') return { engine: 'mysql', name: inst.name, host: c[m.hostKey], port, username: c[m.usernameKey], password: c[m.passwordKey] ?? '', sslEnabled: m.sslKey ? c[m.sslKey] === true : false, ignoreSslErrors: m.ignoreSslErrorsKey ? c[m.ignoreSslErrorsKey] !== false : true };
      if (m.engine === 'mssql') return { engine: 'mssql', name: inst.name, host: c[m.hostKey], port, instanceName: (m.instanceKey && c[m.instanceKey]) || undefined, username: c[m.usernameKey], password: c[m.passwordKey] ?? '', encrypt: m.encryptKey ? c[m.encryptKey] !== false : true, trustServerCertificate: m.trustCertKey ? c[m.trustCertKey] === true : false };
      if (m.engine === 'oracle') return { engine: 'oracle', name: inst.name, host: c[m.hostKey], port, serviceName: (m.serviceKey && c[m.serviceKey]) || undefined, sid: (m.sidKey && c[m.sidKey]) || undefined, username: c[m.usernameKey], password: c[m.passwordKey] ?? '', tls: m.tlsKey ? c[m.tlsKey] === true : false };
      return { engine: 'postgres', name: inst.name, host: c[m.hostKey], port, username: c[m.usernameKey], password: c[m.passwordKey] ?? '', sslMode: (m.sslModeKey && c[m.sslModeKey]) || 'prefer' };
    },
  };
}
