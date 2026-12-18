const TYPES = new Set(['local-socket', 'tcp-proxy', 'ssh']);

/** Fédération Docker : seuls les modules qui déclarent `federation.docker` (opt-in) exposent leurs hôtes ; aucun nom codé en dur. */
export function createDockerFederation({ registry, listInstances, getInstanceAny }) {
  const sources = () => [...registry.values()].filter((e) => e.status === 'loaded' && e.manifest.federation?.docker);
  const val = (c, k) => (k ? c[k] : undefined);
  return {
    /** Hôtes publics (sans secret) : [{ sourceModule, sourceInstanceId, name, connectionType, host }]. */
    async list() {
      const out = [];
      for (const e of sources()) {
        const m = e.manifest.federation.docker;
        for (const inst of await listInstances({ moduleId: e.moduleId })) {
          if (inst.enabled === false) continue;
          const c = inst.config ?? {};
          const connectionType = TYPES.has(val(c, m.connectionTypeKey)) ? c[m.connectionTypeKey] : 'ssh';
          out.push({ sourceModule: e.moduleId, sourceInstanceId: inst.id, name: inst.name, connectionType, host: connectionType === 'local-socket' ? null : String(val(c, m.hostKey) ?? '') });
        }
      }
      return out;
    },
    /** Cible du connecteur `docker` avec secrets déchiffrés : BACKEND UNIQUEMENT. */
    async resolve(sourceInstanceId) {
      const inst = await getInstanceAny(sourceInstanceId);
      const src = inst && sources().find((e) => e.moduleId === inst.moduleId);
      if (!src) throw Object.assign(new Error('NOT_FOUND'), { statusCode: 404 });
      const m = src.manifest.federation.docker; const c = inst.config ?? {};
      const connectionType = TYPES.has(val(c, m.connectionTypeKey)) ? c[m.connectionTypeKey] : 'ssh';
      if (connectionType === 'local-socket') return { name: inst.name, connectionType, socketPath: val(c, m.socketPathKey) || '/var/run/docker.sock' };
      const tls = c[m.tlsEnabledKey] === true;
      const port = Number(val(c, m.portKey));
      return {
        name: inst.name, connectionType, host: val(c, m.hostKey),
        port: Number.isInteger(port) && port > 0 ? port : (connectionType === 'ssh' ? 22 : tls ? 2376 : 2375),
        ...(connectionType === 'ssh' ? { username: val(c, m.usernameKey), password: val(c, m.passwordKey) || undefined, privateKey: val(c, m.privateKeyKey) || undefined, passphrase: val(c, m.passphraseKey) || undefined, hostKeySha256: val(c, m.hostKeySha256Key) || undefined }
          : { tls: { enabled: tls, ca: val(c, m.tlsCaKey) || undefined, cert: val(c, m.tlsCertKey) || undefined, key: val(c, m.tlsKeyKey) || undefined } }),
      };
    },
  };
}
