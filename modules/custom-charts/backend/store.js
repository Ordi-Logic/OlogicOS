// Persistance des tableaux : 1 document par instance dans mod_custom_charts_boards (via ctx.db.forInstance).
import { defaultBoard, validateBoard } from './validate.js';

const col = (ctx, id) => ctx.db.forInstance(id).collection('boards');

export async function loadBoard(ctx, id) {
  const doc = await col(ctx, id).findOne({ key: 'board' });
  if (!doc?.value) return defaultBoard();
  try { return validateBoard(doc.value); } catch { return defaultBoard(); }
}

export async function saveBoard(ctx, id, board) {
  const value = validateBoard(board);
  await col(ctx, id).updateOne({ key: 'board' }, { $set: { value, updatedAt: new Date() } }, { upsert: true });
  return value;
}

/** Tous les tableaux (toutes instances) : usage interne (sondes, MCP list_boards). */
export async function allBoards(ctx) {
  const rows = await ctx.db.collection('boards').find({ key: 'board' }).toArray();
  const out = [];
  for (const r of rows) { try { out.push({ instanceId: String(r.instanceId), board: validateBoard(r.value) }); } catch { /* tableau corrompu ignoré */ } }
  return out;
}

export async function deleteBoard(ctx, id) { await col(ctx, id).deleteMany({}); }
