import { generateToken, parseToken, tokenMatches } from './tokens.js';

const NAME = /^[\w .\-À-ÿ]{1,60}$/;
export class SatelliteError extends Error {
  constructor(code, statusCode = 400) { super(code); this.code = code; this.statusCode = statusCode; }
}

/** Vue publique : jamais de hash de jeton. */
export const toPublic = (s, { online = false, masterVersion = null } = {}) => ({
  id: String(s._id), name: s.name, siteLabel: s.siteLabel ?? '', status: s.status === 'revoked' ? 'revoked' : online ? 'online' : s.status === 'pending' ? 'pending' : 'offline',
  enrolled: Boolean(s.tokenHash), version: s.version ?? null, hostInfo: s.hostInfo ?? null, lastSeenAt: s.lastSeenAt ?? null, createdAt: s.createdAt,
  /** Version différente de celle du maître : à mettre à jour (même release recommandée des deux côtés). */
  outdated: Boolean(s.version && masterVersion && s.version !== masterVersion),
  /** Dernière mise à jour pilotée depuis la console : `{ step, status, percent, to, code, at }` ou null. */
  update: s.lastUpdate ?? null,
  modulesSync: s.modulesSync ? { status: s.modulesSync.status, code: s.modulesSync.code ?? null, at: s.modulesSync.at } : null,
  /** Hôte Docker déclaré lié (mise à jour du conteneur pilotée par le maître) : booléen + id d'instance, aucun secret. */
  dockerHostId: s.dockerHostId ?? null,
  /** Installé en mode « maître secondaire » ; rôle attribué par la console (jamais l'URI MongoDB, seulement sa présence). */
  masterCapable: s.masterCapable === true,
  masterRole: s.masterRole?.enabled ? { priority: s.masterRole.priority, channelUrl: s.masterRole.channelUrl, ownMongoUri: Boolean(s.masterRole.mongoUri) } : null,
  /** Dernier déploiement poussé depuis la console : `{ step, status, percent, kind, target, code, at }` ou null. */
  deploy: s.deploy ?? null,
});

/** Registre des satellites : création, jetons (enrôlement à usage unique → session), révocation. */
export function createSatellitesService({ repo, clock = () => new Date() }) {
  const clean = (v, max) => String(v ?? '').trim().slice(0, max);
  return {
    async create({ name, siteLabel = '' }) {
      name = clean(name, 60);
      if (!NAME.test(name)) throw new SatelliteError('INVALID_NAME');
      let row;
      try { row = await repo.insert({ name, siteLabel: clean(siteLabel, 80), status: 'pending', tokenHash: null, enrollTokenHash: null, createdAt: clock() }); }
      catch (e) { if (e?.code === 11000) throw new SatelliteError('NAME_TAKEN', 409); throw e; }
      return { satellite: row, enrollToken: await this.issueEnrollToken(String(row._id)) };
    },
    /** Nouveau jeton d'enrôlement (invalide le précédent). Le jeton de session existant reste valable tant que non révoqué. */
    async issueEnrollToken(id) {
      const s = await repo.findById(id);
      if (!s) throw new SatelliteError('NOT_FOUND', 404);
      if (s.status === 'revoked') throw new SatelliteError('REVOKED', 409);
      const { token, hash } = generateToken('enroll', String(s._id));
      await repo.update(id, { enrollTokenHash: hash });
      return token;
    },
    /** Échange un jeton d'enrôlement contre un jeton de session ; le jeton d'enrôlement est consommé. */
    async enroll(token) {
      const id = parseToken('enroll', token);
      const s = id ? await repo.findById(id) : null;
      if (!s || s.status === 'revoked' || !tokenMatches(s.enrollTokenHash, token)) return null;
      const { token: session, hash } = generateToken('session', String(s._id));
      await repo.update(id, { tokenHash: hash, enrollTokenHash: null, enrolledAt: clock() });
      return { satellite: { ...s, tokenHash: hash, enrollTokenHash: null }, sessionToken: session };
    },
    async authenticate(token) {
      const id = parseToken('session', token);
      const s = id ? await repo.findById(id) : null;
      return s && s.status !== 'revoked' && tokenMatches(s.tokenHash, token) ? s : null;
    },
    async revoke(id) {
      const s = await repo.update(id, { status: 'revoked', tokenHash: null, enrollTokenHash: null, revokedAt: clock() });
      if (!s) throw new SatelliteError('NOT_FOUND', 404);
      return s;
    },
    async remove(id) { if (!(await repo.remove(id))) throw new SatelliteError('NOT_FOUND', 404); },
    touch: (id, set) => repo.update(id, set),
    get: (id) => repo.findById(id),
    list: () => repo.list(),
  };
}
