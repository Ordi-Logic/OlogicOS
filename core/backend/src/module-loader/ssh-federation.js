const OS_TYPES = new Set(['linux', 'cisco-ios', 'cisco-aireos', 'freebsd']);

/** Fédération SSH : seuls les modules qui déclarent `federation.ssh` (opt-in) exposent leurs cibles ; aucun nom codé en dur. */
export function createSshFederation({ registry, listInstances, getInstanceAny }) {
  const sources = () => [...registry.values()].filter((e) => e.status === 'loaded' && e.manifest.federation?.ssh);
  return {
    /** Cibles SSH publiques (sans secret) : [{ sourceModule, sourceInstanceId, name, host, port, username, osType, status }]. */
    async list({ moduleIds } = {}) {
      const out = [];
      for (const e of sources()) {
        if (moduleIds?.length && !moduleIds.includes(e.moduleId)) continue;
        const m = e.manifest.federation.ssh;
        for (const inst of await listInstances({ moduleId: e.moduleId })) {
          if (inst.enabled === false) continue;
          const c = inst.config ?? {};
          if (!c[m.hostKey] || !c[m.usernameKey]) continue;
          out.push({
            sourceModule: e.moduleId, sourceInstanceId: inst.id, name: inst.name, host: String(c[m.hostKey]),
            port: Number(c[m.portKey]) || 22, username: String(c[m.usernameKey]), status: inst.status ?? null,
            osType: (m.osTypeKey && OS_TYPES.has(c[m.osTypeKey]) ? c[m.osTypeKey] : m.osType),
            group: (m.groupKey && c[m.groupKey]) ? String(c[m.groupKey]) : null,
            environment: (m.environmentKey && c[m.environmentKey]) ? String(c[m.environmentKey]) : null,
          });
        }
      }
      return out;
    },
    /** Cible avec secrets déchiffrés : BACKEND UNIQUEMENT, ne jamais la renvoyer au navigateur ni la journaliser. */
    async resolve(sourceInstanceId) {
      const inst = await getInstanceAny(sourceInstanceId);
      const src = sources().find((e) => e.moduleId === inst.moduleId);
      if (!src) throw Object.assign(new Error('Module source non fédéré'), { statusCode: 404 });
      const m = src.manifest.federation.ssh;
      const c = inst.config;
      const num = Number(c[m.portKey]);
      return {
        sourceModule: inst.moduleId, sourceInstanceId: inst.id, name: inst.name, osType: (m.osTypeKey && OS_TYPES.has(c[m.osTypeKey]) ? c[m.osTypeKey] : m.osType),
        config: { keepAliveIntervalSec: c.keepAliveIntervalSec, recordSessionTranscript: c.recordSessionTranscript },
        host: c[m.hostKey], port: Number.isInteger(num) && num > 0 ? num : 22, username: c[m.usernameKey],
        ...(c[m.passwordKey] ? { password: c[m.passwordKey] } : {}),
        ...(m.privateKeyKey && c[m.privateKeyKey] ? { privateKey: c[m.privateKeyKey] } : {}),
        ...(m.hostKeySha256Key && c[m.hostKeySha256Key] ? { hostKeySha256: c[m.hostKeySha256Key] } : {}),
        ...(m.secondaryPasswordKey && c[m.secondaryPasswordKey] ? { secondaryPassword: c[m.secondaryPasswordKey] } : {}),
      };
    },
  };
}
