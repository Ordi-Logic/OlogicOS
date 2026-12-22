// Persistance : templates / archives / settings (collections mod_report_builder_*, filtre instanceId imposé par ctx.db).
import { randomUUID } from 'node:crypto';

const col = (ctx, instanceId, name) => ctx.db.forInstance(instanceId).collection(name);
const newId = () => randomUUID().replaceAll('-', '').slice(0, 20);
const strip = ({ _id, instanceId, ...rest }) => rest;

export async function ensureIndexes(ctx) {
  try {
    await ctx.db.collection('archives').createIndex({ instanceId: 1, generatedAt: -1 });
    await ctx.db.collection('archives').createIndex({ instanceId: 1, templateId: 1, generatedAt: -1 });
    await ctx.db.collection('templates').createIndex({ instanceId: 1, id: 1 }, { unique: true });
  } catch { /* meilleur effort */ }
}

export const listTemplates = async (ctx, iid) => (await col(ctx, iid, 'templates').find({}).sort({ updatedAt: -1 }).limit(200).toArray()).map(strip);
export const getTemplate = async (ctx, iid, id) => { const d = await col(ctx, iid, 'templates').findOne({ id }); return d ? strip(d) : null; };
export async function saveTemplate(ctx, iid, value, { id, user } = {}) {
  const now = new Date();
  if (id) {
    const r = await col(ctx, iid, 'templates').updateOne({ id }, { $set: { ...value, updatedAt: now } });
    return r.matchedCount ? getTemplate(ctx, iid, id) : null;
  }
  const doc = { id: newId(), ...value, createdBy: user ?? null, createdAt: now, updatedAt: now };
  await col(ctx, iid, 'templates').insertOne(doc);
  return strip(doc);
}
export const deleteTemplate = async (ctx, iid, id) => (await col(ctx, iid, 'templates').deleteOne({ id })).deletedCount > 0;

const LIGHT = { resolvedData: 0, templateSnapshot: 0, aiSummaryText: 0 };
export async function listArchives(ctx, iid, { templateId, from, to, limit = 50 } = {}) {
  const f = {};
  if (templateId) f.templateId = templateId;
  if (from || to) f.generatedAt = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
  return (await col(ctx, iid, 'archives').find(f, { projection: LIGHT }).sort({ generatedAt: -1 }).limit(Math.min(limit, 200)).toArray()).map(strip);
}
export const getArchive = async (ctx, iid, id) => { const d = await col(ctx, iid, 'archives').findOne({ id }); return d ? strip(d) : null; };
export async function insertArchive(ctx, iid, doc) { const full = { id: newId(), ...doc }; await col(ctx, iid, 'archives').insertOne(full); return strip(full); }
/** Seule modification d'une archive : le résultat de livraison (métadonnée d'envoi), jamais son contenu. */
export const recordDeliveries = (ctx, iid, id, deliveries) => col(ctx, iid, 'archives').updateOne({ id }, { $set: { deliveries } });
export const appendDelivery = (ctx, iid, id, delivery) => col(ctx, iid, 'archives').updateOne({ id }, { $push: { deliveries: delivery } });
export const deleteArchive = async (ctx, iid, id) => (await col(ctx, iid, 'archives').deleteOne({ id })).deletedCount > 0;
export const pruneArchives = async (ctx, iid, before) => (await col(ctx, iid, 'archives').deleteMany({ generatedAt: { $lt: before } })).deletedCount;
export const lastScheduled = async (ctx, iid, templateId) => (await col(ctx, iid, 'archives').find({ templateId, trigger: 'schedule' }, { projection: { generatedAt: 1, slot: 1 } }).sort({ generatedAt: -1 }).limit(1).toArray())[0] ?? null;

export const getLogo = async (ctx, iid) => (await col(ctx, iid, 'settings').findOne({ key: 'logo' }))?.dataUri ?? null;
export const setLogo = (ctx, iid, dataUri) => col(ctx, iid, 'settings').updateOne({ key: 'logo' }, { $set: { dataUri, updatedAt: new Date() } }, { upsert: true });
export const clearLogo = (ctx, iid) => col(ctx, iid, 'settings').deleteMany({ key: 'logo' });

/** Réglages effectifs : config de l'instance + défauts. */
export function settingsOf(instance) {
  const c = instance?.config ?? {};
  return {
    organizationName: typeof c.organizationName === 'string' && c.organizationName ? c.organizationName : 'Ordi-Logic',
    paperFormat: c.paperFormat === 'Letter' ? 'Letter' : 'A4',
    defaultOrientation: c.defaultOrientation === 'landscape' ? 'landscape' : 'portrait',
    retentionDays: Math.min(Math.max(Number(c.retentionDays) || 365, 30), 3650),
    aiSummaryEnabled: c.aiSummaryEnabled !== false,
  };
}

/** Logo personnalisé : data-URI PNG/JPEG/SVG ≤ 100 Ko, signature vérifiée, SVG sans script ni ressource externe. */
export function validateLogo(dataUri) {
  const bad = () => Object.assign(new Error('invalid_logo'), { code: 'invalid_logo', statusCode: 400 });
  const m = /^data:(image\/(?:png|jpeg|svg\+xml));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUri ?? ''));
  if (!m) throw bad();
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length === 0 || buf.length > 100 * 1024) throw bad();
  if (m[1] === 'image/png' && !buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) throw bad();
  if (m[1] === 'image/jpeg' && !(buf[0] === 0xff && buf[1] === 0xd8)) throw bad();
  if (m[1] === 'image/svg+xml') {
    const s = buf.toString('utf8');
    if (!/^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(s) || /<script|<foreignObject|\son\w+\s*=|javascript:|(?:href|src)\s*=\s*["'](?!#)|url\(\s*["']?(?!#)|@import|<!ENTITY/i.test(s)) throw bad();
  }
  return dataUri;
}
