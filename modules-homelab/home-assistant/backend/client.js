// Client REST Home Assistant : tout passe par ctx.connectors.rest (Authorization: Bearer). La cible est reconstruite
// à CHAQUE appel depuis la config d'instance (jeton déjà déchiffré par ctx.getInstance) ; rien n'est mémorisé ni journalisé.
// Le flux temps réel est géré par session.js (WebSocket) ; ceci ne sert qu'à l'historique, aux snapshots, au test de connexion
// et au repli `POST /api/services` quand le WebSocket est indisponible.
import { isEntityId } from './filter.js';

export class HaError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}

/** `http(s)://hôte[:port][/préfixe]` sans identifiants, requête ni fragment. Retourne une base terminée par `/`. */
export function baseUrlOf(cfg) {
  const raw = typeof cfg.baseUrl === 'string' ? cfg.baseUrl.trim() : '';
  let u;
  try { u = new URL(raw); } catch { throw new HaError('invalid_target'); }
  if (!['http:', 'https:'].includes(u.protocol) || !u.hostname || u.username || u.password || u.search || u.hash) throw new HaError('invalid_target');
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}/`;
}

const IMG = /^image\/(jpeg|png|webp|gif)\b/i;
const MAX_POINTS = 300;

/** Réduit une série à ≤ MAX_POINTS : moyenne par tranche (numérique) ou échantillonnage régulier (états). */
export function downsample(points, max = MAX_POINTS) {
  if (points.length <= max) return points;
  const size = points.length / max;
  const out = [];
  for (let i = 0; i < max; i++) {
    const slice = points.slice(Math.floor(i * size), Math.floor((i + 1) * size));
    if (!slice.length) continue;
    if (typeof slice[0].v === 'number') out.push({ t: slice[0].t, v: slice.reduce((a, p) => a + p.v, 0) / slice.length });
    else out.push(slice[0]);
  }
  return out;
}

/** Réponse de /api/history/period → { numeric, points: [{t, v}|{t, s}] } (états `unknown`/`unavailable` ignorés). */
export function reduceHistory(body) {
  const series = Array.isArray(body) && Array.isArray(body[0]) ? body[0] : [];
  const rows = [];
  for (const r of series) {
    const t = Date.parse(r?.last_changed ?? r?.last_updated);
    const s = typeof r?.state === 'string' ? r.state : null;
    if (!Number.isFinite(t) || s === null || s === 'unknown' || s === 'unavailable') continue;
    rows.push({ t, s });
  }
  const nums = rows.filter((r) => s2n(r.s) !== null);
  const numeric = rows.length > 0 && nums.length >= rows.length / 2;
  const points = numeric ? nums.map((r) => ({ t: r.t, v: s2n(r.s) })) : rows;
  return { numeric, points: downsample(points) };
}
const s2n = (s) => { if (s === '' || s === null) return null; const n = Number(s); return Number.isFinite(n) ? n : null; };

/** Crée un client lié à une configuration d'instance (baseUrl, accessToken, ignoreSslErrors). */
export function createClient(cfg, ctx, { timeoutMs = 10_000, signal } = {}) {
  const baseUrl = baseUrlOf(cfg);
  const token = typeof cfg.accessToken === 'string' ? cfg.accessToken.trim() : '';
  if (!token || token === '********') throw new HaError('AUTH');
  const auth = { type: 'bearer', token };

  const call = async (method, path, { query, json, maxBytes = 8 * 1024 * 1024, responseType } = {}) => {
    if (signal?.aborted) throw new HaError('TIMEOUT');
    let res;
    try {
      res = await ctx.connectors.rest.request({
        baseUrl, path: path.replace(/^\/+/, ''), method, query, json, timeoutMs, maxBytes, auth, responseType,
        insecure: cfg.ignoreSslErrors !== false,
      });
    } catch (e) {
      throw new HaError(e.code ?? 'CONNECT'); // code du connecteur, jamais le message brut
    }
    if (res.status === 401) throw new HaError('AUTH', 401);
    if (res.status === 403) throw new HaError('FORBIDDEN', 403);
    if (res.status === 404) throw new HaError('NOT_FOUND', 404);
    if (res.status === 400) throw new HaError('invalid_request', 400);
    if (res.status >= 400) throw new HaError(`http_${res.status}`, res.status);
    return res;
  };

  return {
    /** GET /api/ + /api/config + nombre d'entités (/api/states). */
    async test() {
      await call('GET', 'api/');
      const { body: conf } = await call('GET', 'api/config');
      let entityCount = null;
      try {
        const { body } = await call('GET', 'api/states', { maxBytes: 32 * 1024 * 1024 });
        if (Array.isArray(body)) entityCount = body.length;
      } catch (e) { if (e.code === 'AUTH') throw e; /* comptage facultatif */ }
      return {
        version: String(conf?.version ?? '').slice(0, 40) || null,
        locationName: String(conf?.location_name ?? '').slice(0, 100) || null,
        timeZone: String(conf?.time_zone ?? '').slice(0, 60) || null,
        entityCount,
      };
    },

    /** Historique d'une entité sur `hours` heures. */
    async history(entityId, hours) {
      if (!isEntityId(entityId)) throw new HaError('invalid_input');
      const end = new Date();
      const start = new Date(end.getTime() - hours * 3_600_000);
      const { body } = await call('GET', `api/history/period/${start.toISOString()}`, {
        query: { filter_entity_id: entityId, end_time: end.toISOString(), minimal_response: '', no_attributes: '', significant_changes_only: '0' },
      });
      return reduceHistory(body);
    },

    /** Instantané caméra → { contentType, dataUrl } (le jeton ne quitte jamais le backend). */
    async snapshot(entityId) {
      if (!/^camera\.[a-z0-9_]{1,100}$/.test(entityId ?? '')) throw new HaError('invalid_input');
      const { body, headers } = await call('GET', `api/camera_proxy/${entityId}`, { maxBytes: 3 * 1024 * 1024, responseType: 'buffer' });
      const contentType = String(headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
      if (!IMG.test(contentType) || !Buffer.isBuffer(body) || !body.length) throw new HaError('PROTOCOL');
      return { contentType, dataUrl: `data:${contentType};base64,${body.toString('base64')}` };
    },

    /** Repli REST de call_service (données déjà validées par actions.js). */
    async callService({ domain, service, entityId, data }) {
      await call('POST', `api/services/${domain}/${service}`, { json: { entity_id: entityId, ...data } });
      return { ok: true };
    },
  };
}
