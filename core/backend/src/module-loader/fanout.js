import { hostedBy } from '../satellites/hosting.js';
import { executionSatellites } from '../cluster/placement.js';

const PATH = /^\/[A-Za-z0-9/_.-]{0,200}(\?[A-Za-z0-9=&_.%-]{0,200})?$/;
const TIMEOUT_MS = 10_000;

/**
 * `ctx.satellites.fanout` (permission `satellites:fanout`) : rejoue UNE requête de route du module sur chaque satellite en ligne qui
 * héberge au moins une instance de ce module, avec l'identité de l'utilisateur (le satellite réapplique `requireRole`). Sert aux vues
 * globales d'un module (ex. sessions actives) dont l'état vit sur plusieurs sites. Un satellite hors ligne ou en échec est signalé
 * (`ok: false`), jamais d'exception ; seuls les chemins du module sont atteignables (`/api/modules/<id>/…`).
 */
export function createFanout({ moduleId, registry, instancesService, getInstance, getRemote }) {
  return {
    /** → [{ satelliteId, ok, status, body }] ; `body` = JSON de la réponse (ou null). */
    async fanout({ user, method = 'GET', path, body }) {
      const hub = getRemote();
      if (!hub || typeof path !== 'string' || !PATH.test(path) || path.includes('..') || !['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return [];
      // satelliteId -> une instance du module hébergée là-bas (porte la configuration), ou null si le satellite n'héberge le module que par ses cibles.
      const all = await instancesService.list({});
      const hosts = new Map();
      for (const sid of new Set(all.filter((i) => i.enabled !== false).flatMap((i) => executionSatellites(i)))) {
        if (hostedBy(registry, all, sid).has(moduleId)) hosts.set(sid, all.find((i) => i.moduleId === moduleId && i.enabled !== false && executionSatellites(i).includes(sid)) ?? null);
      }
      const uid = String(user?._id ?? user?.id ?? '');
      return Promise.all([...hosts].map(async ([satelliteId, inst]) => {
        if (!hub.isOnline(satelliteId)) return { satelliteId, ok: false, status: 0, body: null };
        try {
          if (uid) hub.noteUser?.(satelliteId, uid);
          const r = await hub.httpRelay(satelliteId, {
            moduleId, method, url: `/api/modules/${moduleId}${path}`, body: body === undefined ? undefined : JSON.stringify(body),
            user: { _id: uid, id: uid, role: user?.role ?? null, email: user?.email ?? null, allowedModules: user?.allowedModules ?? '*' },
            instance: inst ? await getInstance(String(inst.id), moduleId) : null,
          }, { timeoutMs: TIMEOUT_MS });
          let parsed = null; try { parsed = JSON.parse(Buffer.from(r.body, 'base64').toString('utf8')); } catch { /* corps non JSON */ }
          return { satelliteId, ok: r.status >= 200 && r.status < 300, status: r.status, body: parsed };
        } catch { return { satelliteId, ok: false, status: 0, body: null }; }
      }));
    },
  };
}
