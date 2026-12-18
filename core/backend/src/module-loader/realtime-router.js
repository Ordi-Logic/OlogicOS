/**
 * Routage des messages Socket.io `module-message` (permission `realtime:session`) vers le satellite qui porte l'instance visée.
 * Le maître a déjà authentifié l'utilisateur et vérifié rôle et accès au module (events/gateway.js) ; ici on choisit seulement OÙ le handler
 * s'exécute, d'après `satellite.realtime` du manifeste : `instanceKeys` (champs du message contenant un id d'instance), `refKeys` (références
 * `<module>:<instanceId>`) et `sessionKey` (id de session appris à l'ouverture, pour les messages suivants). Aucune instance déléguée
 * visée = handler local, inchangé.
 */
import { hostedBy } from '../satellites/hosting.js';
import { enc } from '../satellites/wire.js';

const MAX_SESSIONS = 10_000;

export function createRealtimeRouter({ registry, getRemote, instancesService, getInstance }) {
  const sessions = new Map(); // `${moduleId}\0${sessionId}` -> { satId, userId }
  const socketSats = new Map(); // socketId -> Set(satelliteId)

  const satOf = async (value) => {
    if (typeof value !== 'string' || !value) return undefined;
    try { const i = await instancesService.get(value); return i?.satelliteId ? { satId: String(i.satelliteId), id: String(i.id), moduleId: i.moduleId } : null; } catch { return undefined; }
  };
  const learn = (moduleId, sessionId, satId, userId) => {
    sessions.set(`${moduleId}\u0000${sessionId}`, { satId, userId });
    if (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
  };
  const userOf = (u) => ({ id: String(u.id ?? u._id), role: u.role ?? null, email: u.email ?? null, allowedModules: u.allowedModules ?? '*' });

  const pick = (o, key) => key.split('.').reduce((v, k) => (v && typeof v === 'object' ? v[k] : undefined), o); // « adhoc.fromInstanceId » : chemin pointé

  async function targetOf(moduleId, payload, user) {
    const rt = registry.get(moduleId)?.manifest?.satellite?.realtime ?? {};
    // `instanceKeys` : l'instance doit être DU module (une instance d'un autre module ne choisit pas où il s'exécute).
    for (const k of rt.instanceKeys ?? []) { const s = await satOf(pick(payload, k)); if (s && s.moduleId === moduleId) return s; }
    for (const k of rt.refKeys ?? []) { const v = pick(payload, k); const s = typeof v === 'string' ? await satOf(v.slice(v.indexOf(':') + 1)) : undefined; if (s) return s; }
    if (rt.sessionKey && typeof payload?.[rt.sessionKey] === 'string') {
      const e = sessions.get(`${moduleId}\u0000${payload[rt.sessionKey]}`);
      if (e && e.userId === String(user.id ?? user._id)) return { satId: e.satId, id: null, moduleId: null };
    }
    return null;
  }

  return {
    wrap: (moduleId, type, local) => async (msgCtx, payload = {}) => {
      const hub = getRemote();
      const user = msgCtx.user ?? {};
      const target = hub ? await targetOf(moduleId, payload, user) : null;
      const satId = target?.satId ?? null;
      if (!satId) {
        // Aucune cible déléguée identifiable (ex. « tout fermer » d'un socket) : les satellites déjà sollicités par ce socket sont prévenus aussi.
        const out = await local(msgCtx, payload);
        const rt = registry.get(moduleId)?.manifest?.satellite?.realtime;
        if (hub && rt && !(rt.instanceKeys ?? []).some((k) => pick(payload, k)) && !(rt.sessionKey && payload?.[rt.sessionKey])) {
          for (const s of socketSats.get(msgCtx.socketId) ?? []) hub.clientMessage(s, { moduleId, type, payload, user: userOf(user), socketId: msgCtx.socketId }).catch(() => {});
        }
        return out;
      }
      // Cible d'un site : le satellite doit déjà héberger une instance activée du module (fédération, audit et configuration y sont attachés).
      if (target.id && !hostedBy(registry, await instancesService.list({}), satId).has(moduleId)) {
        throw Object.assign(new Error('no_instance_on_satellite'), { code: 'no_instance_on_satellite' });
      }
      if (!hub.isOnline(satId)) throw Object.assign(new Error('satellite_offline'), { code: 'satellite_offline' });
      hub.noteUser(satId, user.id ?? user._id);
      if (!socketSats.has(msgCtx.socketId)) socketSats.set(msgCtx.socketId, new Set());
      socketSats.get(msgCtx.socketId).add(satId);
      // Le handler peut appeler `ctx.getInstance` : l'instance déchiffrée (de CE module) voyage avec le message, en mémoire côté satellite.
      const instance = target.id && target.moduleId === moduleId ? enc(await getInstance(target.id, moduleId)) : undefined;
      const res = await hub.clientMessage(satId, { moduleId, type, payload, user: userOf(user), socketId: msgCtx.socketId, ...(instance ? { instance } : {}) });
      const sk = registry.get(moduleId)?.manifest?.satellite?.realtime?.sessionKey;
      if (sk && typeof res?.[sk] === 'string') learn(moduleId, res[sk], satId, String(user.id ?? user._id));
      return res;
    },
    /** Socket navigateur fermé : les satellites qui l'ont servi libèrent flux et sessions. */
    socketGone({ user, socketId }) {
      const hub = getRemote();
      for (const s of socketSats.get(socketId) ?? []) hub?.socketGone(s, { socketId, user: userOf(user ?? {}) });
      socketSats.delete(socketId);
    },
    /** Satellite déconnecté : oublie ses sessions (elles ne survivent pas à la coupure). */
    satelliteDown(satId) {
      for (const [k, e] of sessions) if (e.satId === String(satId)) sessions.delete(k);
      for (const set of socketSats.values()) set.delete(String(satId));
    },
  };
}
