import { randomUUID } from 'node:crypto';
import { resolveSpecialists, legacyToList, SPECIALISTS, SPECIALIST_IDS } from './specialists.js';
import { MASK } from './redact.js';

const DEFAULT_PROMPTS = Object.fromEntries(Object.values(SPECIALISTS).map((s) => [s.id, s.prompt]));

// Persistance (ctx.db → collections mod_ologicos_copilot_*). Les identifiants sont des UUID (pas d'ObjectId).
const RETENTION_DAYS = 90;
const col = (ctx, name) => ctx.db.collection(name);
const MAX_MESSAGES = 400;

export async function ensureIndexes(ctx) {
  try {
    await col(ctx, 'conversations').createIndex({ userId: 1, updatedAt: -1 });
    await col(ctx, 'conversations').createIndex({ updatedAt: 1 }, { expireAfterSeconds: RETENTION_DAYS * 86400 });
    await col(ctx, 'approvals').createIndex({ status: 1, expiresAt: 1 });
    await col(ctx, 'approvals').createIndex({ createdAt: 1 }, { expireAfterSeconds: 30 * 86400 });
    await col(ctx, 'followups').createIndex({ status: 1 });
    await col(ctx, 'followups').createIndex({ createdAt: 1 }, { expireAfterSeconds: 30 * 86400 });
    await col(ctx, 'memories').createIndex({ userId: 1, createdAt: 1 });
    await col(ctx, 'metrics').createIndex({ updatedAt: 1 }, { expireAfterSeconds: 90 * 86400 });
  } catch (e) { ctx.logger.warn({ err: e.message }, 'Index ologicos-copilot non créés'); }
}

/** Au démarrage : plus aucune exécution ni approbation en cours (pas de reprise après redémarrage). */
export async function recoverAfterRestart(ctx) {
  try {
    await col(ctx, 'approvals').updateMany({ status: 'pending' }, { $set: { status: 'expired', decidedAt: new Date() } });
    await col(ctx, 'conversations').updateMany({ status: 'running' }, { $set: { status: 'interrupted' } });
  } catch (e) { ctx.logger.warn({ err: e.message }, 'Nettoyage ologicos-copilot ignoré'); }
}

export async function createConversation(ctx, { userId, instanceId, language, title, workflowId = null }) {
  const now = new Date();
  const doc = { _id: randomUUID(), userId, instanceId, language, title, status: 'idle', messages: [], createdAt: now, updatedAt: now, ...(workflowId ? { workflowId } : {}) };
  await col(ctx, 'conversations').insertOne(doc);
  return doc;
}

export const getConversation = (ctx, id) => col(ctx, 'conversations').findOne({ _id: id });

export async function saveConversation(ctx, id, set) {
  await col(ctx, 'conversations').updateOne({ _id: id }, { $set: { ...set, updatedAt: new Date() } });
}

export async function listConversations(ctx, filter) {
  const rows = await col(ctx, 'conversations').find(filter, { sort: { updatedAt: -1 }, limit: 100, projection: { messages: 0 } }).toArray();
  return rows.map((c) => ({ id: c._id, title: c.title, instanceId: c.instanceId, userId: c.userId, status: c.status, language: c.language, updatedAt: c.updatedAt, createdAt: c.createdAt }));
}

export const deleteConversation = (ctx, id) => col(ctx, 'conversations').deleteOne({ _id: id });
export const capMessages = (messages) => (messages.length > MAX_MESSAGES ? messages.slice(-MAX_MESSAGES) : messages);

// ── Politique d'outils (liste noire gérée par l'admin) ──────────────────────────────────────────────
export async function getPolicy(ctx) {
  const d = await col(ctx, 'settings').findOne({ _id: 'policy' });
  return { deniedModules: d?.deniedModules ?? [], deniedTools: d?.deniedTools ?? [] };
}
export async function setPolicy(ctx, { deniedModules, deniedTools }) {
  await col(ctx, 'settings').updateOne({ _id: 'policy' }, { $set: { deniedModules, deniedTools, updatedAt: new Date() } }, { upsert: true });
}

// ── Prompts rapides, propres à chaque utilisateur (null = suggestions par défaut de l'UI) ─────────────
export async function getUserPrompts(ctx, userId) {
  const d = await col(ctx, 'settings').findOne({ _id: `prompts:${userId}` });
  return d?.items ?? null;
}
export async function setUserPrompts(ctx, userId, items) {
  if (items === null) return void await col(ctx, 'settings').deleteOne({ _id: `prompts:${userId}` });
  await col(ctx, 'settings').updateOne({ _id: `prompts:${userId}` }, { $set: { items, updatedAt: new Date() } }, { upsert: true });
}

// ── Mémoire du homelab : notes propres à chaque utilisateur ───────────────────────────────────────────
export const MAX_MEMORIES = 50;
export const MAX_MEMORY_CHARS = 500;
export async function listMemories(ctx, userId) {
  const rows = await col(ctx, 'memories').find({ userId }, { sort: { createdAt: 1 }, limit: MAX_MEMORIES }).toArray();
  return rows.map((m) => ({ id: m._id, text: m.text, createdAt: m.createdAt }));
}
/** → id de la note, ou null si le quota de l'utilisateur est atteint. */
export async function addMemory(ctx, userId, text) {
  if ((await listMemories(ctx, userId)).length >= MAX_MEMORIES) return null;
  const _id = randomUUID();
  await col(ctx, 'memories').insertOne({ _id, userId, text, createdAt: new Date() });
  return _id;
}
export async function deleteMemory(ctx, userId, id) {
  if (!await col(ctx, 'memories').findOne({ _id: id, userId })) return false;
  await col(ctx, 'memories').deleteOne({ _id: id, userId });
  return true;
}

// ── Approbations (copie auditée ; l'état d'attente vit en mémoire) ─────────────────────────────────
export const insertApproval = (ctx, doc) => col(ctx, 'approvals').insertOne(doc);
export const updateApproval = (ctx, id, set) => col(ctx, 'approvals').updateOne({ _id: id }, { $set: set });

// ── Cas d'évaluation du routage (admin) ────────────────────────────────────────────────────────────
const EVAL_ID = 'eval-cases';
export async function getEvalCases(ctx) {
  const d = await col(ctx, 'settings').findOne({ _id: EVAL_ID });
  return Array.isArray(d?.list) ? d.list : [];
}
export async function setEvalCases(ctx, list) {
  await col(ctx, 'settings').updateOne({ _id: EVAL_ID }, { $set: { list, updatedAt: new Date() } }, { upsert: true });
}

// ── Spécialistes (défauts intégrés + personnalisés, gérés par l'admin ; clé API du modèle dédié scellée) ────────────
const SPEC_ID = 'specialists';
const keyAad = (id) => `copilot-specialist:${id}`;
const unsealModel = (ctx, s) => {
  if (!s?.model?.apiKeySealed) return s;
  const { apiKeySealed, ...m } = s.model;
  try { return { ...s, model: { ...m, apiKey: ctx.crypto.decrypt(apiKeySealed, keyAad(s.id)) } }; } catch { return { ...s, model: m }; }
};
async function readStoredList(ctx) {
  const d = await col(ctx, 'settings').findOne({ _id: SPEC_ID });
  return Array.isArray(d?.list) ? d.list : legacyToList(d?.items);
}
const writeStoredList = (ctx, list) => col(ctx, 'settings').updateOne({ _id: SPEC_ID }, { $set: { list, updatedAt: new Date() }, $unset: { items: '' } }, { upsert: true });

/** Liste résolue (défauts + personnalisés) ; la clé API du modèle dédié est déchiffrée (usage backend seul, jamais renvoyée). */
export async function getSpecialists(ctx) {
  return resolveSpecialists({ list: (await readStoredList(ctx)).map((s) => unsealModel(ctx, s)) });
}
export async function putSpecialist(ctx, spec) {
  const list = await readStoredList(ctx);
  const prev = list.find((s) => s.id === spec.id);
  const entry = { ...spec };
  if (DEFAULT_PROMPTS[spec.id] === entry.prompt) delete entry.prompt;
  if (entry.model) {
    const { apiKey, ...m } = entry.model;
    const keep = prev?.model?.apiKeySealed && (!apiKey || apiKey === MASK) && prev.model.baseUrl === m.baseUrl;
    entry.model = { ...m, ...(apiKey && apiKey !== MASK ? { apiKeySealed: ctx.crypto.encrypt(apiKey, keyAad(spec.id)) } : keep ? { apiKeySealed: prev.model.apiKeySealed } : {}) };
  }
  await writeStoredList(ctx, [...list.filter((s) => s.id !== spec.id), entry]);
}
// ── Recettes personnalisées (admin ; aucun secret, donc pas de scellage) ─────────────────────────────────────────────
const RECIPES_ID = 'recipes';
export async function getCustomRecipes(ctx) {
  const d = await col(ctx, 'settings').findOne({ _id: RECIPES_ID });
  return Array.isArray(d?.list) ? d.list : [];
}
export async function putCustomRecipe(ctx, recipe) {
  const list = await getCustomRecipes(ctx);
  await col(ctx, 'settings').updateOne({ _id: RECIPES_ID }, { $set: { list: [...list.filter((r) => r.id !== recipe.id), recipe], updatedAt: new Date() } }, { upsert: true });
}
export async function removeCustomRecipe(ctx, id) {
  const list = await getCustomRecipes(ctx);
  await col(ctx, 'settings').updateOne({ _id: RECIPES_ID }, { $set: { list: list.filter((r) => r.id !== id), updatedAt: new Date() } }, { upsert: true });
}

export async function removeSpecialist(ctx, id) { await writeStoredList(ctx, (await readStoredList(ctx)).filter((s) => s.id !== id)); }
/** Réinitialise un défaut (`id`) ou tous les défauts (sans `id`) ; les personnalisés sont conservés. */
export async function resetSpecialists(ctx, id = null) {
  await writeStoredList(ctx, (await readStoredList(ctx)).filter((s) => !SPECIALIST_IDS.includes(s.id) || (id && s.id !== id)));
}

// ── Routeur d'intention (réglages globaux du module ; clé API scellée) ──────────────────────────────────────────
export async function getRouterSettings(ctx) {
  const d = await col(ctx, 'settings').findOne({ _id: 'router' });
  if (!d?.config) return null;
  const { apiKeySealed, ...c } = d.config;
  let intentApiKey;
  if (apiKeySealed) { try { intentApiKey = ctx.crypto.decrypt(apiKeySealed, 'copilot-router-key'); } catch { /* clé illisible : ignorée */ } }
  return { ...c, ...(intentApiKey ? { intentApiKey } : {}) };
}
export async function setRouterSettings(ctx, config) {
  const prev = await col(ctx, 'settings').findOne({ _id: 'router' });
  const { intentApiKey, ...c } = config;
  const keep = prev?.config?.apiKeySealed && (!intentApiKey || intentApiKey === MASK) && prev.config.intentBaseUrl === c.intentBaseUrl;
  const sealed = intentApiKey && intentApiKey !== MASK ? ctx.crypto.encrypt(intentApiKey, 'copilot-router-key') : keep ? prev.config.apiKeySealed : undefined;
  await col(ctx, 'settings').updateOne({ _id: 'router' }, { $set: { config: { ...c, ...(sealed ? { apiKeySealed: sealed } : {}) }, updatedAt: new Date() } }, { upsert: true });
}
export const resetRouterSettings = (ctx) => col(ctx, 'settings').deleteOne({ _id: 'router' });

// ── Workflows de raisonnement (graphes JSON validés par workflow/schema.js, gérés par l'admin) ─────────
export const listWorkflows = (ctx) => col(ctx, 'workflows').find({}, { sort: { updatedAt: -1 }, limit: 50 }).toArray();
export const getWorkflow = (ctx, id) => col(ctx, 'workflows').findOne({ _id: id });
export const countWorkflows = (ctx) => col(ctx, 'workflows').countDocuments({});
export async function putWorkflow(ctx, workflow, { published, userId }) {
  await col(ctx, 'workflows').updateOne({ _id: workflow.id }, { $set: { workflow, published, updatedAt: new Date(), updatedBy: userId }, $inc: { version: 1 } }, { upsert: true });
}
export const deleteWorkflow = (ctx, id) => col(ctx, 'workflows').deleteOne({ _id: id });
