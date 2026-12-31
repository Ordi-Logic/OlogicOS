import { ObjectId } from 'mongodb';
import { ERROR_TYPES } from '../system/error-reports.js';

export function createEventsRepo(db) {
  const col = db.collection('system_events');
  return {
    insert: (ev) => col.insertOne({
      eventId: ev.id, ts: ev.ts, type: ev.type, severity: ev.severity,
      moduleId: ev.moduleId, instanceId: ev.instanceId, payload: ev.payload, ack: false,
    }),
    count: (eventId, count) => col.updateOne({ eventId }, { $set: { 'payload.count': count, ack: false } }),
    /** Les rapports d'erreurs (réservés aux administrateurs) sont exclus sauf demande explicite. */
    async list({ moduleId, instanceId, severity, before, limit = 50, includeErrors = false } = {}) {
      const q = includeErrors ? {} : { type: { $nin: ERROR_TYPES } };
      if (moduleId) q.moduleId = moduleId;
      if (instanceId) q.instanceId = instanceId;
      if (severity) q.severity = { $in: severity.split(',') };
      if (before) q.ts = { $lt: new Date(before) };
      return col.find(q).sort({ ts: -1 }).limit(Math.min(Math.max(limit, 1), 200)).toArray();
    },
    async findById(id) {
      try { return await col.findOne({ _id: ObjectId.createFromHexString(String(id)) }); } catch { return null; }
    },
    async ack(id) {
      try {
        return await col.findOneAndUpdate({ _id: ObjectId.createFromHexString(String(id)) }, { $set: { ack: true } }, { returnDocument: 'after' });
      } catch {
        return null;
      }
    },
  };
}
