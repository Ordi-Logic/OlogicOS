// Dépôts en mémoire (mêmes interfaces que les dépôts Mongo) pour les tests d'intégration sans base de données.
const pick = (f) => (x) => Object.entries(f ?? {}).every(([k, v]) => !v || x[k] === v);

// Compteur d'ids global au processus : comme les ObjectId, deux dépôts de tests ne produisent jamais le même id.
let n = 0;

import { createMemoryPasswordResetsRepo } from './repos/password-resets.js';
import { createMemoryDesktopsRepo } from './repos/desktops.js';
import { createMemoryIntegrationsRepo } from './integrations/repo.js';
import { createMemorySetupRepo } from './repos/setup.js';
import { createMemoryLicenseRepo } from './repos/license.js';
import { createMemoryInstanceIdentityRepo } from './repos/instance-identity.js';
import { createMemoryVaultRepo } from './vault/repo.js';
import { createMemoryVaultAuditRepo } from './vault/audit.js';
import { createMemoryExtensionDevicesRepo } from './auth/extension-devices.js';
import { createMemorySatellitesRepo } from './repos/satellites.js';
import { createMemoryAccessRepo } from './storage/access.js';
import { createMemoryGroupsRepo } from './repos/groups.js';
import { createMemoryIdentityProvidersRepo } from './repos/identity-providers.js';
import { createMemoryIdpRepo } from './repos/idp.js';

export function memoryRepos() {
  const users = []; const insts = []; const jobs = []; const events = []; const keys = []; const audits = [];
  const tokens = new Map();
  return {
    groups: createMemoryGroupsRepo(),
    identityProviders: createMemoryIdentityProvidersRepo(),
    idp: createMemoryIdpRepo(),
    users: {
      findByExternal: async (src, ext) => users.find((u) => u.authSource === src && u.externalId === String(ext)) ?? null,
      listBySource: async (src) => users.filter((u) => u.authSource === src),
      removeGroup: async (gid) => { for (const u of users) if (u.groupIds) u.groupIds = u.groupIds.filter((x) => x !== String(gid)); },
      count: async () => users.length,
      findByEmail: async (e) => users.find((u) => u.email === String(e).trim().toLowerCase()) ?? null,
      findById: async (id) => users.find((u) => String(u._id) === String(id)) ?? null,
      create: async (d) => { const u = { _id: `u${++n}`, tokenVersion: 0, locale: 'fr', theme: 't', isActive: true, allowedModules: '*', ...d, email: String(d.email).trim().toLowerCase() }; users.push(u); return u; },
      touchLogin: async () => {}, bumpTokenVersion: async (id) => { const u = users.find((x) => String(x._id) === String(id)); if (u) u.tokenVersion++; },
      updatePreferences: async (id, set) => { const u = users.find((x) => String(x._id) === String(id)); Object.assign(u, set); return u; },
      list: async () => users.map((u) => ({ ...u })),
      countActiveAdmins: async () => users.filter((u) => u.role === 'admin' && u.isActive !== false).length,
      update: async (id, set) => { const u = users.find((x) => String(x._id) === String(id)); Object.assign(u, set); return u; },
      unset: async (id, fields) => { const u = users.find((x) => String(x._id) === String(id)); if (u) for (const f of fields) delete u[f]; },
      addAppPassword: async (id, entry, max) => { const u = users.find((x) => String(x._id) === String(id)); if (!u || (u.appPasswords?.length ?? 0) >= max) return false; u.appPasswords = [...(u.appPasswords ?? []), entry]; return true; },
      removeAppPassword: async (id, pwId) => { const u = users.find((x) => String(x._id) === String(id)); const before = u?.appPasswords?.length ?? 0; if (u) u.appPasswords = (u.appPasswords ?? []).filter((e) => e.id !== String(pwId)); return !!u && u.appPasswords.length < before; },
      touchAppPassword: async (id, pwId) => { const e = users.find((x) => String(x._id) === String(id))?.appPasswords?.find((x) => x.id === String(pwId)); if (e) e.lastUsedAt = new Date(); },
      remove: async (id) => { const i = users.findIndex((x) => String(x._id) === String(id)); if (i < 0) return false; users.splice(i, 1); return true; },
    },
    settings: (() => { let d = null; return { get: async () => (d ? structuredClone(d) : null), save: async (doc, rev) => { if ((d?.rev ?? 0) !== rev) return null; d = { _id: 'global', ...structuredClone(doc), rev: rev + 1, updatedAt: new Date() }; return structuredClone(d); } }; })(),
    audit: { insert: async (d) => { audits.push(d); }, list: async (f = {}) => audits.filter((a) => !f.action || a.action.startsWith(f.action)).reverse(), _all: audits },
    refreshTokens: {
      insert: async (t) => { tokens.set(t.tokenHash, t); },
      findByHash: async (h) => tokens.get(h) ?? null,
      deleteBySid: async (sid) => { for (const [h, t] of tokens) if (t.sid === sid) tokens.delete(h); },
      hasSid: async (sid) => [...tokens.values()].some((t) => t.sid === sid && t.expiresAt > new Date()),
      consume: async (h) => { const t = tokens.get(h); if (!t || t.expiresAt <= new Date()) return null; tokens.delete(h); return t; },
      deleteByHash: async (h) => { tokens.delete(h); },
      deleteAllForUser: async (id) => { for (const [h, t] of tokens) if (t.userId === String(id)) tokens.delete(h); },
    },
    instances: {
      newId: () => `i${++n}`,
      insert: async (d) => { insts.push(structuredClone(d)); },
      findById: async (id) => insts.find((i) => i._id === id) ?? null,
      findByName: async (m, name) => insts.find((i) => i.moduleId === m && i.name === name) ?? null,
      list: async (f = {}) => insts.filter(pick(f)),
      update: async (id, { set, unset }) => {
        const i = insts.find((x) => x._id === id);
        for (const [k, v] of Object.entries(set)) { const [a, b] = k.split('.'); b ? (i[a][b] = v) : (i[a] = v); }
        for (const k of Object.keys(unset)) { const [a, b] = k.split('.'); if (b) delete i[a][b]; else delete i[a]; }
        return structuredClone(i);
      },
      replaceSecret: async (id, field, expected, next) => { const i = insts.find((x) => x._id === id); if (!i || i.secrets?.[field]?.ct !== expected.ct) return false; i.secrets[field] = next; return true; },
      delete: async (id) => { const i = insts.findIndex((x) => x._id === id); if (i >= 0) insts.splice(i, 1); },
      reassignOwner: async (from, to) => { let n = 0; for (const i of insts) if (i.ownerId === String(from)) { i.ownerId = String(to); n++; } return n; },
      setStatus: async (id, status, seen) => { const i = insts.find((x) => x._id === id); if (i) { i.status = status; if (seen) i.lastSeenAt = seen; } },
      _all: insts,
    },
    moduleDefinitions: { replaceAll: async () => {} },
    jobs: {
      ensure: async ({ moduleId, instanceId, jobId, intervalMs }) => {
        let j = jobs.find((x) => x.moduleId === moduleId && x.instanceId === instanceId && x.jobId === jobId);
        if (!j) { j = { _id: `j${++n}`, moduleId, instanceId, jobId, intervalMs, enabled: true, consecutiveFailures: 0, lastStatus: null }; jobs.push(j); }
        return { ...j };
      },
      findById: async (id) => { const j = jobs.find((x) => x._id === id); return j ? { ...j } : null; },
      list: async (f = {}) => jobs.filter(pick(f)).map((j) => ({ ...j })),
      update: async (id, set) => { const j = jobs.find((x) => x._id === id); Object.assign(j, set); return { ...j }; },
      deleteForInstance: async (iid) => { for (let i = jobs.length - 1; i >= 0; i--) if (jobs[i].instanceId === iid) jobs.splice(i, 1); },
      deleteExcept: async (iid, ids) => { for (let i = jobs.length - 1; i >= 0; i--) if (jobs[i].instanceId === iid && !ids.includes(jobs[i].jobId)) jobs.splice(i, 1); },
      _all: jobs,
    },
    events: {
      insert: async (ev) => { events.push({ _id: `e${++n}`, ...ev, ack: false }); },
      count: async (eventId, count) => { const e = events.find((x) => x.eventId === eventId || x.id === eventId); if (e) Object.assign(e, { payload: { ...e.payload, count }, ack: false }); },
      list: async (f = {}) => events.filter(pick({ moduleId: f.moduleId, instanceId: f.instanceId })).filter((e) => f.includeErrors || !e.type?.startsWith('core.error.')).reverse().slice(0, f.limit ?? 50),
      findById: async (id) => events.find((x) => x._id === id) ?? null,
      ack: async (id) => { const e = events.find((x) => x._id === id); if (e) e.ack = true; return e ?? null; },
      _all: events,
    },
    passwordResets: createMemoryPasswordResetsRepo(),
    desktops: createMemoryDesktopsRepo(),
    setup: createMemorySetupRepo(),
    license: createMemoryLicenseRepo(),
    instanceIdentity: createMemoryInstanceIdentityRepo(),
    vault: createMemoryVaultRepo(),
    vaultAudit: createMemoryVaultAuditRepo(),
    extensionDevices: createMemoryExtensionDevicesRepo(),
    integrations: createMemoryIntegrationsRepo(),
    storageAccess: createMemoryAccessRepo(),
    satellites: createMemorySatellitesRepo(),
    apiKeys: {
      insert: async (d) => { const k = { _id: `k${++n}`, ...d }; keys.push(k); return { ...k }; },
      findActiveByHash: async (h) => { const k = keys.find((x) => x.keyHash === h && !x.revokedAt); return k ? { ...k } : null; },
      list: async () => keys.map(({ keyHash, ...k }) => k),
      revoke: async (id) => { const k = keys.find((x) => x._id === id && !x.revokedAt); if (!k) return null; k.revokedAt = new Date(); return { ...k }; },
      touch: async (id) => { const k = keys.find((x) => x._id === id); if (k) k.lastUsedAt = new Date(); },
      _all: keys,
    },
  };
}
