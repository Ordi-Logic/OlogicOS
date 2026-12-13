import { MongoClient } from 'mongodb';
import { config as defaultConfig } from './env.js';

let client;
let db;

export async function connectDb(config = defaultConfig) {
  client = new MongoClient(config.mongoUri, { serverSelectionTimeoutMS: 5000 });
  await client.connect();
  db = client.db(config.mongoDb);
  return db;
}

export const getDb = () => {
  if (!db) throw new Error('Mongo non connecté');
  return db;
};

export async function pingDb() {
  await getDb().command({ ping: 1 });
}

export async function closeDb() {
  await client?.close();
}
