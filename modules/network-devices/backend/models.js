// Gestionnaire de modèles : collection `models` (globale au module, pas par instance).
import { SEED_MODELS } from './seed.js';
import { NetError, validateModel, MODEL_ID } from './validate.js';

const col = (ctx) => ctx.db.collection('models');
const strip = ({ _id, ...m }) => m;

/** Seed idempotent : insère les profils fournis manquants et met à jour ceux déjà `builtin`. Ne touche jamais aux profils utilisateur. */
export async function seedModels(ctx) {
  try {
    const c = col(ctx);
    for (const m of SEED_MODELS) {
      const v = validateModel(m, { allowBuiltin: true });
      const cur = await c.findOne({ modelId: v.modelId });
      if (!cur) await c.insertOne(v);
      else if (cur.builtin) await c.updateOne({ modelId: v.modelId }, { $set: v });
    }
  } catch (e) { ctx.logger?.warn?.({ err: e.code ?? 'db' }, 'network-devices : seed des modèles ignoré'); }
}

export async function listModels(ctx) {
  const rows = await col(ctx).find({}, { sort: { vendor: 1, modelName: 1 } }).toArray();
  return rows.map(strip);
}

export async function getModel(ctx, modelId) {
  if (typeof modelId !== 'string' || !MODEL_ID.test(modelId)) return null;
  const m = await col(ctx).findOne({ modelId });
  return m ? strip(m) : null;
}

export async function createModel(ctx, body) {
  const v = validateModel({ ...body, builtin: false });
  if (await getModel(ctx, v.modelId)) throw new NetError('CONFLICT');
  await col(ctx).insertOne(v);
  return v;
}

export async function updateModel(ctx, modelId, body) {
  const cur = await getModel(ctx, modelId);
  if (!cur) throw new NetError('NOT_FOUND');
  if (cur.builtin) throw new NetError('BUILTIN_READONLY');
  const v = validateModel({ ...body, modelId, builtin: false });
  await col(ctx).updateOne({ modelId }, { $set: v });
  return v;
}

export async function deleteModel(ctx, modelId, { inUse }) {
  const cur = await getModel(ctx, modelId);
  if (!cur) throw new NetError('NOT_FOUND');
  if (cur.builtin) throw new NetError('BUILTIN_READONLY');
  if (await inUse(modelId)) throw new NetError('MODEL_IN_USE');
  await col(ctx).deleteOne({ modelId });
  return { ok: true };
}

export async function cloneModel(ctx, modelId, newId, newName) {
  const cur = await getModel(ctx, modelId);
  if (!cur) throw new NetError('NOT_FOUND');
  return createModel(ctx, { ...cur, modelId: newId, modelName: newName ?? `${cur.modelName} (copy)`, builtin: false });
}
