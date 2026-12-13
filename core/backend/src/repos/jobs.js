import { ObjectId } from 'mongodb';

const toId = (id) => (id instanceof ObjectId ? id : ObjectId.createFromHexString(String(id)));

export function createJobsRepo(db) {
  const col = db.collection('scheduled_jobs');
  return {
    /** Retourne le job existant ou le crée (les réglages utilisateur survivent aux redémarrages). */
    async ensure({ moduleId, instanceId, jobId, intervalMs }) {
      const key = { moduleId, instanceId: String(instanceId), jobId };
      return col.findOneAndUpdate(
        key,
        { $setOnInsert: { ...key, intervalMs, enabled: true, lastRunAt: null, lastStatus: null, lastDurationMs: null, lastError: null, nextRunAt: null, consecutiveFailures: 0 } },
        { upsert: true, returnDocument: 'after' },
      );
    },
    findById: (id) => col.findOne({ _id: toId(id) }),
    list: (f = {}) => col.find(Object.fromEntries(Object.entries(f).filter(([, v]) => v))).sort({ moduleId: 1, instanceId: 1, jobId: 1 }).toArray(),
    update: (id, set) => col.findOneAndUpdate({ _id: toId(id) }, { $set: set }, { returnDocument: 'after' }),
    deleteForInstance: (instanceId) => col.deleteMany({ instanceId: String(instanceId) }),
    deleteExcept: (instanceId, jobIds) => col.deleteMany({ instanceId: String(instanceId), jobId: { $nin: jobIds } }),
  };
}
