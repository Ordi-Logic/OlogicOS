// Résolution des cibles SSH : instances Bastion + modules fédérés (ctx.federation). Aucun secret dans la liste publique.
import { BastionError, targetIdOf, parseTargetId } from './validate.js';

const pub = (t) => ({
  id: targetIdOf(t), sourceModule: t.sourceModule, sourceInstanceId: t.sourceInstanceId, name: t.name, host: t.host, port: t.port,
  username: t.username, osType: t.osType, group: t.group ?? null, environment: t.environment ?? null,
});

export async function listTargets(ctx) {
  const all = ctx.federation ? await ctx.federation.list() : [];
  return all.map(pub).sort((a, b) => a.sourceModule.localeCompare(b.sourceModule) || a.name.localeCompare(b.name));
}

/** Cible complète (secrets déchiffrés) : BACKEND UNIQUEMENT. */
export async function resolveTarget(ctx, targetId) {
  const { sourceInstanceId } = parseTargetId(targetId);
  let t;
  try { t = await ctx.federation.resolve(sourceInstanceId); } catch { throw new BastionError('target_not_found'); }
  if (targetIdOf(t) !== targetId) throw new BastionError('target_not_found');
  if (!t.host || !t.username || (!t.password && !t.privateKey)) throw new BastionError('target_incomplete');
  return t;
}

/** Forme attendue par ctx.connectors.ssh (aucun champ supplémentaire dans la clé de pool). */
export const sshTarget = (t) => ({
  host: t.host, port: t.port, username: t.username, password: t.password, privateKey: t.privateKey, passphrase: t.passphrase, hostKeySha256: t.hostKeySha256,
});
