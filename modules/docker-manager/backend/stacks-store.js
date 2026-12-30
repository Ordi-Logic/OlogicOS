// Persistance des stacks déployées (collection `stacks`, filtrée par instance). Valeurs `isSecret` chiffrées AES-256-GCM via ctx.crypto
// (AAD `stack:<instanceId>:<stack>:<clé>`) ; jamais renvoyées en clair, jamais écrites sur disque.
import { MASK } from './validate.js';

const col = (ctx, id) => { try { return ctx.db?.forInstance(id).collection('stacks') ?? null; } catch { return null; } };
const aad = (inst, stack, key) => `stack:${inst.id}:${stack}:${key}`;

export async function saveStack(ctx, inst, { stackName, composeYaml, env = [], userId, repository = null }) {
  const c = col(ctx, inst.id);
  if (!c) return;
  const stored = env.map((e) => (e.isSecret
    ? { key: e.key, isSecret: true, enc: ctx.crypto.encrypt(e.value ?? '', aad(inst, stackName, e.key)) }
    : { key: e.key, isSecret: false, value: e.value ?? '' }));
  await c.updateOne({ stackName }, { $set: { stackName, composeYaml, env: stored, repository, updatedAt: new Date(), updatedBy: userId ?? null } }, { upsert: true });
}

/** `decrypt:true` → backend uniquement (redéploiement). Sinon secrets masqués. */
export async function loadStack(ctx, inst, stackName, { decrypt = false } = {}) {
  const d = await col(ctx, inst.id)?.findOne({ stackName }).catch(() => null);
  if (!d) return null;
  const env = (d.env ?? []).map((e) => (e.isSecret
    ? { key: e.key, isSecret: true, value: decrypt ? ctx.crypto.decrypt(e.enc, aad(inst, stackName, e.key)) : MASK }
    : { key: e.key, isSecret: false, value: e.value }));
  return { stackName: d.stackName, composeYaml: d.composeYaml, env, repository: d.repository ?? null, updatedAt: d.updatedAt ? new Date(d.updatedAt).toISOString() : null };
}

/** Oublie une stack supprimée (YAML et variables chiffrées). */
export const dropStack = async (ctx, inst, stackName) => { await col(ctx, inst.id)?.deleteOne({ stackName }); };

export async function listStacks(ctx, inst) {
  const rows = (await col(ctx, inst.id)?.find({}, { sort: { updatedAt: -1 }, limit: 200 }).toArray().catch(() => [])) ?? [];
  return rows.map((d) => ({ stackName: d.stackName, updatedAt: d.updatedAt ? new Date(d.updatedAt).toISOString() : null, variables: (d.env ?? []).length, repository: d.repository ?? null }));
}
