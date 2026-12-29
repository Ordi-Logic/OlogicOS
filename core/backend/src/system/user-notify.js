import { canAccessModule } from '../auth/access.js';

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const TOKEN = /^[A-Za-z0-9_-]{32,128}$/;
const ACTIONS = ['approve', 'reject'];

const text = (t, max) => ({ fr: String(t?.fr ?? '').slice(0, max), en: String(t?.en ?? t?.fr ?? '').slice(0, max) });

/**
 * Notification d'une action à traiter, adressée à UN compte (permission `notifications:user`), vers chaque transport
 * enregistré (Web Push, téléphones appairés). Les boutons appellent `POST /api/modules/<moduleId>/actions/<ref>`
 * avec le jeton à usage unique fourni par le module, qui seul décide de sa validité.
 */
export function createUserNotifier({ users, groupResolver, log, now = Date.now }) {
  const transports = new Set();
  return {
    addTransport(fn) { transports.add(fn); return () => transports.delete(fn); },
    /** `false` si la demande est refusée (compte, module ou contenu) ou expirée. */
    async notify(moduleId, userId, { ref, expiresAt, title, body, actions = [], token } = {}) {
      const expires = new Date(expiresAt);
      if (!ID.test(String(ref)) || !TOKEN.test(String(token)) || !(expires.getTime() > now())) return false;
      const user = await users.findById(String(userId));
      if (!user || user.isActive === false || user.serviceOnly === true) return false;
      const effective = groupResolver ? await groupResolver.apply(user) : user;
      if (!canAccessModule({ role: user.role, allowedModules: effective.allowedModules ?? '*' }, moduleId)) return false;
      const notice = { moduleId, ref, token, expiresAt: expires, title: text(title, 80), body: text(body, 200), actions: ACTIONS.filter((a) => actions.includes(a)) };
      await Promise.all([...transports].map(async (send) => {
        try { await send(user, notice); } catch (e) { log?.warn?.({ code: e?.code ?? 'FAILED' }, 'Notification d’action non envoyée'); }
      }));
      return true;
    },
  };
}
