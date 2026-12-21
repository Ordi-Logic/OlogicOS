/**
 * Droits effectifs d'un compte à partir de ses groupes (`user.groupIds`).
 *  - admin → `'*'` ; utilisateur à `'*'` → `'*'` ;
 *  - sinon union de sa liste et de celles de ses groupes (un groupe à `'*'` donne `'*'`).
 * Un utilisateur sans groupe garde exactement sa liste.
 */
export function effectiveAllowedModules(user, groups = []) {
  if (!user) return '*';
  const own = user.allowedModules ?? '*';
  if (user.role === 'admin' || own === '*') return '*';
  const set = new Set(own);
  for (const g of groups) {
    if (g.allowedModules === '*') return '*';
    for (const m of g.allowedModules ?? []) set.add(m);
  }
  return [...set];
}

/**
 * Résolveur avec cache court (les groupes changent rarement). `invalidate()` est appelé à chaque écriture de groupe ou d'appartenance.
 * `apply(user)` renvoie une copie de la fiche avec `allowedModules` effectif (la fiche stockée n'est jamais modifiée).
 */
export function createGroupResolver(groupsRepo, { ttlMs = 5000, now = Date.now } = {}) {
  let cache = null;
  const load = async () => {
    if (cache && now() - cache.at < ttlMs) return cache.map;
    const map = new Map(((await groupsRepo?.list?.()) ?? []).map((g) => [g.id, g]));
    cache = { at: now(), map };
    return map;
  };
  return {
    invalidate() { cache = null; },
    async groupsOf(user) {
      if (!user?.groupIds?.length) return [];
      const map = await load();
      return user.groupIds.map((id) => map.get(String(id))).filter(Boolean);
    },
    async allowedModules(user) { return effectiveAllowedModules(user, await this.groupsOf(user)); },
    async apply(user) {
      if (!user) return user;
      const allowedModules = await this.allowedModules(user);
      return allowedModules === user.allowedModules ? user : { ...user, allowedModules };
    },
  };
}
