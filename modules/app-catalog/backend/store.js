// Recettes personnalisées et historique des déploiements (collections `mod_app_catalog_*`). Aucun secret n'y est écrit.
import { randomUUID } from 'node:crypto';

const KEEP = 300;
export class CatalogError extends Error {
  constructor(code, statusCode = 400, extra = {}) { super(code); this.code = code; this.statusCode = statusCode; Object.assign(this, extra); }
}
const strip = (d) => { if (!d) return null; const { _id, ...x } = d; return { id: _id, ...x }; };

export function createStore(ctx, { clock = () => new Date() } = {}) {
  // Sans base (Setup Mode), `ctx.db` existe mais ne rend aucune collection : le catalogue livré reste consultable.
  const col = (name) => { try { return ctx.db.collection(name); } catch { return null; } };
  const recipes = () => { const c = col('recipes'); if (!c) throw new CatalogError('STORE_UNAVAILABLE', 503); return c; };
  const runs = () => col('deployments');

  return {
    listRecipes: async () => ((await col('recipes')?.find({}, { sort: { updatedAt: -1 }, limit: 500 }).toArray()) ?? []).map(strip),
    getRecipe: async (id) => strip(await col('recipes')?.findOne({ _id: String(id) })),

    async createRecipe(doc, by) {
      const now = clock();
      const full = { _id: randomUUID(), ...doc, rev: 1, createdBy: by, updatedBy: by, createdAt: now, updatedAt: now };
      await recipes().insertOne(full);
      return strip(full);
    },
    /** Compare-and-set sur `rev` : deux administrateurs ne s'écrasent pas. */
    async updateRecipe(id, rev, patch, by) {
      const r = await recipes().updateOne({ _id: String(id), rev }, { $set: { ...patch, rev: rev + 1, updatedBy: by, updatedAt: clock() } });
      if (r.matchedCount) return this.getRecipe(id);
      throw (await this.getRecipe(id)) ? new CatalogError('RECIPE_CHANGED', 409) : new CatalogError('NOT_FOUND', 404);
    },
    async removeRecipe(id) { if (!(await recipes().deleteOne({ _id: String(id) })).deletedCount) throw new CatalogError('NOT_FOUND', 404); },

    async saveRun(id, view) { await runs()?.updateOne({ _id: String(id) }, { $set: view }, { upsert: true }); },
    getRun: async (id) => strip(await runs()?.findOne({ _id: String(id) })),
    listRuns: async (filter = {}) => ((await runs()?.find(filter, { sort: { at: -1 }, limit: 100 }).toArray()) ?? []).map(strip),
    /** Au démarrage : un déploiement encore « en cours » a été interrompu par l'arrêt du serveur ; l'historique est borné. */
    async recover() {
      const c = runs(); if (!c) return;
      await c.updateMany({ status: 'running' }, { $set: { status: 'failed', step: 'failed', code: 'INTERRUPTED', cleanable: false } });
      const old = await c.find({}, { sort: { at: -1 }, skip: KEEP, limit: 1000 }).toArray();
      if (old.length) await c.deleteMany({ _id: { $in: old.map((d) => d._id) } });
    },
  };
}
