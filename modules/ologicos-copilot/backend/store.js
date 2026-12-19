import { randomUUID } from 'node:crypto';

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

// ── Réglages des spécialistes (activation + addendum de prompt, gérés par l'admin) ────────────────────
export async function getSpecialistSettings(ctx) {
  const d = await col(ctx, 'settings').findOne({ _id: 'specialists' });
  return { items: d?.items ?? {} };
}
export async function setSpecialistSettings(ctx, { items }) {
  await col(ctx, 'settings').updateOne({ _id: 'specialists' }, { $set: { items, updatedAt: new Date() } }, { upsert: true });
}

// ── Workflows de raisonnement (graphes JSON validés par workflow/schema.js, gérés par l'admin) ─────────
export const listWorkflows = (ctx) => col(ctx, 'workflows').find({}, { sort: { updatedAt: -1 }, limit: 50 }).toArray();
export const getWorkflow = (ctx, id) => col(ctx, 'workflows').findOne({ _id: id });
export const countWorkflows = (ctx) => col(ctx, 'workflows').countDocuments({});
export async function putWorkflow(ctx, workflow, { published, userId }) {
  await col(ctx, 'workflows').updateOne({ _id: workflow.id }, { $set: { workflow, published, updatedAt: new Date(), updatedBy: userId }, $inc: { version: 1 } }, { upsert: true });
}
export const deleteWorkflow = (ctx, id) => col(ctx, 'workflows').deleteOne({ _id: id });
