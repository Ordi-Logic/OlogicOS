/**
 * Auditeur du cœur : `audit(req, action, { actor, actorEmail, target, outcome, meta })`.
 * N'échoue jamais (un problème d'audit ne doit pas casser la requête) ; `meta` est filtré par liste blanche (repos/audit.js).
 */
export function createAuditor({ repo, log }) {
  return (req, action, { actor, actorEmail, target, outcome = 'success', meta } = {}) => {
    const who = actor ?? req?.currentUser;
    Promise.resolve(repo.insert({
      ts: new Date(), action, outcome,
      actorId: who ? String(who._id) : null,
      actorEmail: who?.email ?? (actorEmail ? String(actorEmail).trim().toLowerCase().slice(0, 254) : null),
      targetType: target?.type ?? null, targetId: target?.id ? String(target.id) : null,
      ip: req?.ip ?? null, meta: meta ?? {},
    })).catch((e) => log?.error?.({ err: e.message }, 'Audit non enregistré'));
  };
}
