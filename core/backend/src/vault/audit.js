// Journal d'audit du coffre (`system_vault_audit`). Aucune valeur de secret : les champs sont construits par liste blanche.
export const AUDIT_ACTIONS = ['REVEAL', 'CREATE', 'UPDATE', 'DELETE', 'GENERATE', 'ATTACH', 'TEST', 'VISIBILITY_CHANGE', 'TOTP_CODE', 'AUTOFILL', 'EXTENSION_PAIR', 'EXTENSION_REVOKE'];

import { visibilityOf } from '../auth/ownership.js';
import { isPrivateToOther } from './vaultService.js';

const clip = (v, n) => (v === null || v === undefined ? null : String(v).slice(0, n));
const escape = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function auditRow(req, action, { credential = null, credentialId = null, outcome = 'success', reason = null, origin = null } = {}) {
  const u = req?.currentUser;
  return {
    timestamp: new Date(), action, outcome, reason: clip(reason, 80),
    userId: u ? String(u._id) : null, username: clip(u?.email, 254),
    credentialId: clip(credential?.id ?? credentialId, 64), credentialLabel: clip(credential?.label, 120),
    ipAddress: clip(req?.ip, 64),
    ...(origin ? { origin: clip(origin, 300) } : {}),
    // Libellé d'une entrée privée : masqué à la lecture pour tous sauf son propriétaire (`maskAuditRows`).
    ...(credential && visibilityOf(credential) === 'private' && credential.ownerId ? { privateOwner: String(credential.ownerId) } : {}),
  };
}

/** Journal rendu à `user` : les libellés d'entrées privées d'autrui (à l'écriture ou aujourd'hui) sont masqués. */
export function maskAuditRows(rows, user, entries = []) {
  const current = new Set(entries.filter((e) => isPrivateToOther(user, e)).map((e) => e.id));
  return rows.map(({ privateOwner, ...row }) => {
    const hidden = (privateOwner && privateOwner !== String(user?._id)) || current.has(row.credentialId);
    return hidden ? { ...row, credentialLabel: null, ...(row.origin ? { origin: null } : {}) } : row;
  });
}

export function createVaultAuditRepo(db) {
  const col = db.collection('system_vault_audit');
  return {
    insert: async (row) => { await col.insertOne({ ...row }); },
    list({ action, credentialId, username, from, to, before, limit = 100 } = {}) {
      const q = {};
      if (action) q.action = action;
      if (credentialId) q.credentialId = credentialId;
      if (username) q.username = { $regex: escape(username), $options: 'i' };
      const ts = {};
      if (from) ts.$gte = new Date(from);
      if (to) ts.$lte = new Date(to);
      if (before) ts.$lt = new Date(before);
      if (Object.keys(ts).length) q.timestamp = ts;
      return col.find(q, { projection: { _id: 0 } }).sort({ timestamp: -1 }).limit(limit).toArray();
    },
  };
}

export function createMemoryVaultAuditRepo() {
  const rows = [];
  return {
    insert: async (row) => { rows.push({ ...row }); },
    list: async ({ action, credentialId, username, from, to, before, limit = 100 } = {}) => rows
      .filter((r) => (!action || r.action === action) && (!credentialId || r.credentialId === credentialId)
        && (!username || String(r.username ?? '').toLowerCase().includes(String(username).toLowerCase()))
        && (!from || r.timestamp >= new Date(from)) && (!to || r.timestamp <= new Date(to)) && (!before || r.timestamp < new Date(before)))
      .slice().reverse().slice(0, limit),
    _all: rows,
  };
}
