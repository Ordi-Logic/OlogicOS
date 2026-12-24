// Déploiements lancés depuis le catalogue : lancement, suivi (moteur en mémoire, sinon historique), nettoyage.
import { CatalogError } from './store.js';

export const userId = (u) => (u ? String(u._id ?? u.id) : null);

export function createService({ ctx, deployments, catalog, store }) {
  const meta = new Map(); // deploymentId → { recipeId, appName } le temps du déploiement
  const mine = (row, user) => user?.role === 'admin' || row.userId === userId(user);
  // Les entrées du coffre sont privées : leur identifiant n'est rendu qu'à leur propriétaire.
  const show = ({ userId: owner, ...row }, user) => ({ ...row, vault: owner === userId(user) ? row.vault ?? [] : [] });

  deployments.onFinished(async (v) => {
    const m = meta.get(v.id); meta.delete(v.id);
    const { id, ...row } = v;
    const type = v.status === 'completed' ? 'deployed' : 'deploy_failed';
    ctx.events.emit(`app-catalog.${type}`, { app: v.appId, name: v.name, target: v.target, method: v.method, managed: v.managed, ...(v.code ? { code: v.code } : {}) }, { severity: v.code ? 'warning' : 'info' });
    await store.saveRun(id, { ...row, ...m });
  });

  async function launch({ recipeId, rev, name, target, method, params, visibility, createInstance, lxc }, user) {
    const e = await catalog.launchable(recipeId, rev, user);
    const { deploymentId } = await deployments.start({ recipe: e.recipe, recipeId: e.id, appId: e.appId, moduleId: e.moduleId, name, target, method, params, visibility, createInstance, lxc, user });
    const m = { appName: e.name, userName: user?.email ?? null };
    // Une fin immédiate peut avoir déjà écrit l'historique : ne pas la recouvrir par l'état « en cours ».
    const live = deployments.get(deploymentId);
    meta.set(deploymentId, m);
    if (live?.status === 'running') { const { id: _id, log: _l, ...row } = live; await store.saveRun(deploymentId, { ...row, ...m, userId: userId(user) }); }
    const now = deployments.get(deploymentId);
    if (now && now.status !== 'running') { const { id: _id, ...row } = now; meta.delete(deploymentId); await store.saveRun(deploymentId, { ...row, ...m, userId: userId(user) }); }
    return { deploymentId, entry: e };
  }

  async function get(id, user) {
    const saved = await store.getRun(id);
    const live = deployments.get(id, { user });
    if (live) return { appName: saved?.appName ?? null, ...live, vault: !saved || saved.userId === userId(user) ? live.vault : [] };
    if (!saved || !mine(saved, user)) throw new CatalogError('NOT_FOUND', 404);
    // Après un redémarrage, le moteur ne sait plus ce qu'il a créé : aucun nettoyage proposé.
    return show({ ...saved, cleanable: false }, user);
  }

  async function list(user) {
    const rows = await store.listRuns(user?.role === 'admin' ? {} : { userId: userId(user) });
    const live = new Map(deployments.list({ user }).map((v) => [v.id, v]));
    const seen = new Set(rows.map((r) => r.id));
    return [...[...live.values()].filter((v) => !seen.has(v.id)), ...rows.map((r) => ({ ...show(r, user), ...(live.has(r.id) ? { ...live.get(r.id), vault: r.userId === userId(user) ? live.get(r.id).vault : [] } : { cleanable: false }) }))]
      .map(({ log: _l, ...r }) => r).sort((a, b) => new Date(b.at) - new Date(a.at));
  }

  async function cleanup(id, user) {
    const v = await deployments.cleanup(id, { user });
    const { id: _id, ...row } = v;
    await store.saveRun(id, row);
    return get(id, user);
  }
  return { launch, get, list, cleanup };
}
