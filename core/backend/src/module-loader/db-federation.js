const ENGINES = new Set(['postgres', 'mongodb']);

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
          if (m.engine === 'postgres' && !(c[m.hostKey] && c[m.usernameKey])) continue;
          if (m.engine === 'mongodb' && !c[m.uriKey]) continue;
          out.push({ sourceModule: e.moduleId, sourceInstanceId: inst.id, name: inst.name, engine: m.engine, host: m.engine === 'postgres' ? String(c[m.hostKey]) : null, port: m.engine === 'postgres' ? (Number(c[m.portKey]) || 5432) : null });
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
      return { engine: 'postgres', name: inst.name, host: c[m.hostKey], port: Number.isInteger(num) && num > 0 ? num : 5432, username: c[m.usernameKey], password: c[m.passwordKey] ?? '', sslMode: (m.sslModeKey && c[m.sslModeKey]) || 'prefer' };
    },
  };
}
