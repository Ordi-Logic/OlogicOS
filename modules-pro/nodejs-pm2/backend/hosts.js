// Machine cible d'une instance : une machine Linux (SSH) ou un hôte Docker DÉJÀ déclarés dans OlogicOS. Seul l'id est stocké ;
// les identifiants sont relus à chaque opération et ne sont ni copiés ni journalisés.
import { PmError } from './validate.js';

/** → { docker: true, target, address } (API Docker) ou { docker: false, target, address } (SSH). */
export async function resolveHost(ctx, cfg) {
  try {
    if (cfg.hostKind === 'docker') {
      const t = await ctx.dockerHosts.resolve(cfg.hostRef);
      return { docker: true, target: t, address: t.host ?? null };
    }
    const t = await ctx.federation.resolve(cfg.hostRef);
    if (t.osType !== 'linux') throw new PmError('invalid_target');
    return {
      docker: false, address: t.host,
      target: { host: t.host, port: t.port, username: t.username, ...(t.privateKey ? { privateKey: t.privateKey, passphrase: t.passphrase } : { password: t.password }), ...(t.hostKeySha256 ? { hostKeySha256: t.hostKeySha256 } : {}) },
    };
  } catch (e) {
    throw e instanceof PmError ? e : new PmError('HOST_NOT_FOUND');
  }
}
