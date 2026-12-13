import { ObjectId } from 'mongodb';

const toId = (id) => ObjectId.createFromHexString(String(id));

export function createApiKeysRepo(db) {
  const col = db.collection('api_keys');
  return {
    async insert(doc) {
      const { insertedId } = await col.insertOne(doc);
      return { ...doc, _id: insertedId };
    },
    findActiveByHash: (keyHash) => col.findOne({ keyHash, revokedAt: null }),
    list: () => col.find({}, { projection: { keyHash: 0 } }).sort({ createdAt: -1 }).toArray(),
    async revoke(id) {
      try {
        return await col.findOneAndUpdate({ _id: toId(id), revokedAt: null }, { $set: { revokedAt: new Date() } }, { returnDocument: 'after', projection: { keyHash: 0 } });
      } catch {
        return null;
      }
    },
    touch: (id) => col.updateOne({ _id: id }, { $set: { lastUsedAt: new Date() } }),
  };
}
