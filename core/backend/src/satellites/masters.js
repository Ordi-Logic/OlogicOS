/**
 * Administration des maîtres (côté maître actif) : désignation d'un satellite comme maître secondaire, envoi des secrets partagés par le canal
 * épinglé, bascule volontaire, retour automatique, diffusion de la liste des maîtres aux satellites, alerte si un secondaire n'est plus prêt.
 * Rôle stocké dans `system_satellites.masterRole` : `{ enabled, priority, channelUrl, mongoUri? (chiffrée) }`. Aucun secret n'est jamais relu par l'API.
 */
import { createHmac } from 'node:crypto';
import { checkMasterUrl } from '../satellite/agent.js';
import { SatelliteError } from './service.js';

const STALE_MS = 45_000;
export const mongoUriAad = (id) => `satellite:${id}:masterMongoUri`;
const CODES = new Set(['MONGO_UNREACHABLE', 'DB_MISMATCH', 'BAD_REQUEST', 'SATELLITE_OFFLINE', 'SATELLITE_TIMEOUT']);

export function createMastersService({ node, service, hub, crypto, config, bus, log = console, version = null, timers = true, notReadyMs = 90_000, clock = () => Date.now() }) {
  const pushed = new Map(); // satelliteId → dernier envoi (évite les renvois en boucle)
  const designating = new Set(); // désignation en cours : le secondaire annonce ses clés avant que le rôle ne soit enregistré
  const badSince = new Map(); const alerted = new Set();
  let list = []; let timer = null;

  const role = (s) => s?.masterRole ?? null;
  function message(s, r = role(s), clusterId = null) {
    const id = String(s._id); const own = r.mongoUri ? crypto.decrypt(r.mongoUri, mongoUriAad(id)) : null;
    const body = { nodeId: id, name: s.name, clusterId, masterKey: config.masterKey, masterKeyId: config.masterKeyId, oldKeys: config.oldKeys ?? '', jwtSecret: config.jwtSecret, mongoUri: own ?? config.mongoUri, mongoDb: config.mongoDb, channelUrl: r.channelUrl };
    return { ...body, rev: createHmac('sha256', Buffer.from(config.masterKey, 'hex')).update(JSON.stringify(body)).digest('hex').slice(0, 40) };
  }
  const push = async (s, r) => hub.standbyConfig(String(s._id), message(s, r, await node.store.clusterId()));

  async function view() {
    const [nodes, sats, lease, settings] = await Promise.all([node.store.listNodes(), service.list(), node.store.read(), node.store.getConfig()]);
    const item = (n, extra) => ({ id: n?.nodeId ?? extra.id, kind: n?.kind ?? 'secondary', name: n?.name ?? extra.name, active: (n?.nodeId ?? extra.id) === lease?.holder, online: !!n && n.ageMs < STALE_MS, ready: !!n && n.ageMs < STALE_MS && n.ready === true, reasons: n?.reasons ?? [], warnings: n?.warnings ?? [], missingModules: n?.missing ?? [], version: n?.version ?? null, channelUrl: n?.channelUrl ?? null, lastSeenAt: n?.lastSeenAt ?? null, ...extra });
    const primaries = nodes.filter((n) => n.kind === 'primary' && (n.nodeId === lease?.holder || n.ageMs < 7 * 86_400_000)).sort((a, b) => a.ageMs - b.ageMs).slice(0, 1);
    const secondaries = sats.filter((s) => role(s)?.enabled && s.status !== 'revoked').sort((a, b) => role(a).priority - role(b).priority);
    return {
      activeId: lease?.holder ?? null, activeKind: node.kind, term: lease?.term ?? 0, since: lease?.since ?? null, failback: settings.failback, failbackDelaySeconds: settings.failbackDelaySeconds,
      switchingTo: lease?.requestedTo ?? null,
      items: [...primaries.map((n) => item(n, { priority: 0 })), ...secondaries.map((s) => item(nodes.find((n) => n.nodeId === String(s._id)), { id: String(s._id), name: s.name, kind: 'secondary', priority: role(s).priority, channelUrl: role(s).channelUrl }))],
    };
  }

  const find = async (id) => { const s = await service.get(id); if (!s || s.status === 'revoked') throw new SatelliteError('NOT_FOUND', 404); return s; };
  const isActive = async (id) => (await node.store.read())?.holder === String(id);

  async function refresh() {
    const next = await node.masters();
    if (JSON.stringify(next) === JSON.stringify(list)) return;
    list = next; hub.broadcastMasters(list);
  }
  /** Un secondaire hors ligne ou non prêt : un seul avertissement, puis un retour à la normale. */
  async function watch() {
    const now = clock(); const v = await view(); const seen = new Set();
    for (const m of v.items.filter((x) => x.kind === 'secondary' && !x.active)) {
      seen.add(m.id);
      if (m.ready) { badSince.delete(m.id); if (alerted.delete(m.id)) bus.emit({ type: 'core.master.standby_ready', severity: 'info', persist: true, payload: { satelliteId: m.id, name: m.name } }); continue; }
      if (!badSince.has(m.id)) badSince.set(m.id, now);
      if (now - badSince.get(m.id) >= notReadyMs && !alerted.has(m.id)) { alerted.add(m.id); bus.emit({ type: 'core.master.standby_not_ready', severity: 'warning', payload: { satelliteId: m.id, name: m.name, reason: m.online ? (m.reasons[0] ?? 'NOT_READY') : 'OFFLINE' } }); }
    }
    for (const id of badSince.keys()) if (!seen.has(id)) { badSince.delete(id); alerted.delete(id); }
  }
  const tick = async () => { try { await refresh(); await watch(); } catch (e) { log.warn?.({ err: e.message }, 'Suivi des maîtres en erreur'); } };

  return {
    view, tick, current: () => list,
    async designate(id, { priority, channelUrl, mongoUri } = {}) {
      const s = await find(id);
      if (!hub.isOnline(id)) throw new SatelliteError('SATELLITE_OFFLINE', 409);
      if (s.masterCapable !== true) throw new SatelliteError('NOT_MASTER_CAPABLE', 409);
      if (version && s.version && s.version !== version) throw new SatelliteError('VERSION_MISMATCH', 409);
      const before = role(s);
      let url = channelUrl || before?.channelUrl;
      if (!url && s.hostInfo?.address) url = `https://${s.hostInfo.address.includes(':') ? `[${s.hostInfo.address}]` : s.hostInfo.address}:3001`;
      if (!url) throw new SatelliteError('CHANNEL_URL_REQUIRED');
      try { url = checkMasterUrl(url); } catch { throw new SatelliteError('INVALID_CHANNEL_URL'); }
      if (mongoUri && !/^mongodb(\+srv)?:\/\/\S+$/.test(mongoUri)) throw new SatelliteError('INVALID_MONGO_URI');
      const others = (await service.list()).filter((x) => role(x)?.enabled && String(x._id) !== String(id)).map((x) => role(x).priority);
      const next = {
        enabled: true, priority: priority ?? before?.priority ?? Math.max(0, ...others) + 1, channelUrl: url,
        // `null` : reprendre l'URI du maître ; absent : garder l'existante.
        mongoUri: mongoUri ? crypto.encrypt(mongoUri, mongoUriAad(id)) : mongoUri === null ? null : (before?.mongoUri ?? null),
      };
      // Le secondaire vérifie la base AVANT que la désignation ne soit enregistrée.
      if (designating.has(String(id))) throw new SatelliteError('DESIGNATION_IN_PROGRESS', 409);
      designating.add(String(id));
      try {
        try { await push(s, next); } catch (e) { throw new SatelliteError(CODES.has(e.code) ? e.code : 'DESIGNATION_FAILED', 409); }
        await service.touch(id, { masterRole: next });
      } finally { designating.delete(String(id)); }
      pushed.set(String(id), clock());
      return view();
    },
    /** Retire le rôle et fait effacer les secrets. `erased: false` : nœud hors ligne, les clés y restent (à renouveler). */
    async remove(id) {
      const s = await service.get(id); if (!s) throw new SatelliteError('NOT_FOUND', 404);
      if (!role(s)?.enabled) return { erased: true };
      if (await isActive(id)) throw new SatelliteError('MASTER_ACTIVE', 409);
      await service.touch(id, { masterRole: { ...role(s), enabled: false, mongoUri: null } });
      const erased = await hub.standbyRevoke(String(id)).then(() => true, () => false);
      await node.store.removeNode(String(id));
      await refresh();
      return { erased };
    },
    async promote(id) {
      const v = await view(); const m = v.items.find((x) => x.id === String(id));
      if (!m) throw new SatelliteError('NOT_FOUND', 404);
      if (m.active) throw new SatelliteError('ALREADY_ACTIVE', 409);
      if (!m.online) throw new SatelliteError('MASTER_OFFLINE', 409);
      if (!m.ready) throw new SatelliteError(m.reasons[0] ?? 'NOT_READY', 409);
      await node.store.requestTransfer(m.id);
      return { requested: true, id: m.id };
    },
    setConfig: async (set) => { await node.store.setConfig(set); return node.store.getConfig(); },
    /** Heartbeat : capacité annoncée ; secrets renvoyés s'ils ont changé (rotation de clé), par le maître principal seulement. */
    async onHeartbeat(id, info) {
      if (designating.has(String(id))) return;
      const s = await service.get(id); if (!s) return;
      const capable = info?.capable === true;
      if ((s.masterCapable === true) !== capable) await service.touch(id, { masterCapable: capable });
      if (!capable) return;
      if (!role(s)?.enabled) { if (info.rev) await hub.standbyRevoke(String(id)).catch(() => {}); return; } // retiré pendant qu'il était hors ligne
      if (node.kind !== 'primary' || clock() - (pushed.get(String(id)) ?? -Infinity) < 60_000) return;
      const msg = message(s, role(s), await node.store.clusterId());
      if (info.rev === msg.rev) return;
      pushed.set(String(id), clock());
      await hub.standbyConfig(String(id), msg).then(() => log.info?.({ satelliteId: id }, 'Configuration du maître secondaire renouvelée'), (e) => log.warn?.({ satelliteId: id, code: e.code }, 'Configuration du maître secondaire non renouvelée'));
    },
    start() { if (timers && !timer) { timer = setInterval(tick, 10_000); timer.unref?.(); } return tick(); },
    stop() { clearInterval(timer); timer = null; },
  };
}

/** Rotation de la clé maître : URI MongoDB propres aux secondaires. */
export async function rotateMasterRoleSecrets({ repo, crypto, dryRun = false }) {
  const report = { secrets: 0, rotated: 0, upToDate: 0, failed: [] };
  for (const s of await repo.list()) {
    const p = s.masterRole?.mongoUri; if (!p) continue;
    report.secrets++;
    if (p.v === crypto.currentKeyId) { report.upToDate++; continue; }
    try {
      const aad = mongoUriAad(String(s._id)); const next = crypto.encrypt(crypto.decrypt(p, aad), aad);
      if (!dryRun) await repo.update(s._id, { masterRole: { ...s.masterRole, mongoUri: next } });
      report.rotated++;
    } catch (e) { report.failed.push({ id: String(s._id), field: 'masterRole.mongoUri', reason: e.message }); }
  }
  return report;
}
