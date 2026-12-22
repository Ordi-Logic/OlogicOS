import os from 'node:os';
import { readConfig, networkSignature, policySignature, ipMatcher } from './config.js';
import { createStats, aggregate } from './stats.js';
import { createNfsServer } from './nfs/index.js';

const MOD = 'nfs-server';
const SOURCE_TTL_MS = 60_000;
const HEALTH_EVERY_MS = 30_000;
const AUDIT_EVERY_MS = 60_000;
const RANGES = { '1h': [3_600_000, 60_000], '24h': [86_400_000, 900_000], '7d': [7 * 86_400_000, 3_600_000], '30d': [30 * 86_400_000, 21_600_000] };
export const RANGE_KEYS = Object.keys(RANGES);
const RANK = { none: 0, read: 1, write: 2 };
const minLevel = (a, b) => (RANK[a] <= RANK[b] ? a : b);
const BIND_CODES = ['PORT_IN_USE', 'PORT_DENIED', 'BIND_FAILED', 'PORT_TAKEN', 'PORT_PROTOCOL_MISMATCH', 'INVALID_PORT', 'INVALID_ADDRESS'];
const listening = (l) => !!l?.tcp?.listening;

/**
 * État d'exécution des serveurs NFS du module (un par instance) : écoute TCP du cœur (`ctx.listeners.bindTcp`), sources de fichiers du nœud
 * (`ctx.storage.open({ share: true, node })`), identités (idmap → comptes OlogicOS), statistiques. Le job `sync` (10 s) rapproche l'état
 * de la configuration. AUTH_SYS ne prouve rien : l'autorisation repose sur l'IP du client (réévaluée à chaque requête) puis sur l'idmap.
 */
export function createRuntime() {
  const servers = new Map();
  let ctx = null;
  const db = (id) => ctx.db.forInstance(id);

  function make(id) {
    return {
      id, cfg: null, errors: [], node: null, name: '', sig: null, polSig: null, listen: null, pmListen: null, bindError: null, pmError: null,
      users: new Map(), folderIds: new Map(), userDirs: new Set(), sources: new Map(), health: { status: 'unknown', issues: [] }, lastHealthAt: 0,
      flags: new Set(), stats: createStats(), conns: new Set(), rate: new Map(), audited: new Map(), allow: null, deny: null, exAllow: new Map(), exDeny: new Map(), server: null,
    };
  }

  // --- sources de fichiers du nœud ------------------------------------------------------------------------------------------
  async function source(st, ref) {
    const hit = st.sources.get(ref);
    const now = Date.now();
    if (hit?.h && now - hit.at < SOURCE_TTL_MS) return hit.h;
    if (hit?.p) return hit.p;
    if (!ctx.storage?.open) throw Object.assign(new Error('UNAVAILABLE'), { code: 'UNAVAILABLE' });
    const entry = hit ?? { h: null, at: 0, p: null };
    st.sources.set(ref, entry);
    entry.p = ctx.storage.open({ share: true, node: st.node }, ref).then((h) => {
      const old = entry.h; entry.h = h; entry.at = Date.now();
      if (old) setTimeout(() => old.close?.().catch?.(() => {}), 30_000).unref?.();
      return h;
    }).finally(() => { entry.p = null; });
    return entry.p;
  }
  function dropSources(st) {
    for (const e of st.sources.values()) if (e.h) setTimeout(() => e.h.close?.().catch?.(() => {}), 5_000).unref?.();
    st.sources.clear();
  }

  /** Vue d'un export : sous-dossier racine appliqué, source rouverte de façon transparente quand son cache expire. */
  function rooted(st, m, sub = '') {
    const base = [m.rootPath, sub].filter(Boolean).join('/');
    const pre = (rel) => (base ? (rel ? `${base}/${rel}` : base) : rel);
    const h = () => source(st, m.source);
    return {
      stat: async (p) => (await h()).stat(pre(p)),
      listAll: async (p) => (await h()).listAll(pre(p)),
      read: async (p, o) => (await h()).read(pre(p), o),
      write: async (p, s, o) => (await h()).write(pre(p), s, o),
      mkdir: async (p) => (await h()).mkdir(pre(p)),
      rename: async (a, b) => (await h()).rename(pre(a), pre(b)),
      remove: async (p, o) => (await h()).remove(pre(p), o),
    };
  }

  /** Crée `rootPath/sub` niveau par niveau (les pilotes ne créent pas récursivement). Mémorisé par cycle de politique. */
  async function ensureDir(st, m, sub) {
    const key = `${m.name}\0${sub}`;
    if (st.userDirs.has(key)) return;
    const h = await source(st, m.source);
    let cur = '';
    for (const seg of [...(m.rootPath ? m.rootPath.split('/') : []), sub]) {
      cur = cur ? `${cur}/${seg}` : seg;
      try { await h.stat(cur); } catch (e) {
        if (e?.code !== 'NOT_FOUND') throw e;
        try { await h.mkdir(cur); } catch (e2) { if (e2?.code !== 'EXISTS') throw e2; }
      }
    }
    st.userDirs.add(key);
  }

  // --- identité et droits ------------------------------------------------------------------------------------------------------
  function audit(st, ip, exportName, cred, ok, userId, anon) {
    const k = `${ip}|${cred?.uid ?? '-'}|${exportName}|${ok ? 1 : 0}`;
    const now = Date.now();
    if (now - (st.audited.get(k) ?? 0) < AUDIT_EVERY_MS) return;
    if (st.audited.size > 5000) st.audited.clear();
    st.audited.set(k, now);
    st.stats.auth({ ok, guest: anon });
    // Journal d'accès : aucune donnée de fichier ; l'IP sert à l'enquête (réservée aux admins à la lecture).
    db(st.id).collection('access').insertOne({ ts: new Date(), ip, uid: cred?.uid ?? null, gid: cred?.gid ?? null, export: exportName, ok, user: userId ?? null, anon: !!anon, node: st.node ?? 'master' }).catch(() => {});
  }

  /**
   * Autorisation d'une requête (appelée à chaque appel NFS) : IP (instance puis export) → identité (squash, idmap, anonyme) → droit effectif
   * = min(export, plafond de la source, rôle du compte, anonyme). Retourne `null` (refus) ou { level, uid, gid, view }.
   */
  async function authorize(st, ip, cred, exportName) {
    const cfg = st.cfg;
    const m = cfg?.exports.find((e) => e.name === exportName);
    if (!m || st.errors.length) return null;
    const denyAudit = (u) => { audit(st, ip, exportName, cred, false, u, false); return null; };
    if (st.deny?.any && st.deny.test(ip)) return denyAudit(null);
    if (st.allow?.any && !st.allow.test(ip)) return denyAudit(null);
    const ed = st.exDeny.get(m.name); const ea = st.exAllow.get(m.name);
    if (ed?.any && ed.test(ip)) return denyAudit(null);
    if (ea?.any && !ea.test(ip)) return denyAudit(null);

    // Identité : l'uid/gid d'AUTH_SYS est déclaratif. root est écrasé (squash) sauf `none` ; `all` écrase tout le monde.
    const uid = cred?.flavor === 1 ? cred.uid : null;
    let user = null; let anon = false;
    if (cfg.authMode === 'idmap' && uid !== null && cfg.squash !== 'all' && !(cfg.squash === 'root' && uid === 0)) {
      const hit = cfg.idmap.find((e) => e.uid === uid && (e.gid === null || e.gid === cred.gid));
      user = hit ? st.users.get(hit.userId) ?? null : null;
      if (hit && !user) return denyAudit(hit.userId); // compte inactif / inconnu : refus net, pas de repli anonyme
    }
    if (!user) {
      anon = true;
      if (cfg.authMode === 'idmap' && !cfg.anonFallback) return denyAudit(null);
    }
    if (m.users.length && !(user && m.users.includes(user.id))) return denyAudit(user?.id ?? null);
    if (m.userFolder && !user) return denyAudit(null);

    let ceiling = 'read';
    try { ceiling = (await source(st, m.source)).access ?? 'read'; } catch { /* source injoignable : l'ouverture échouera, le montage reste lecture */ }
    let level = minLevel(m.access, ceiling);
    if (anon && !cfg.allowGuestWrite) level = minLevel(level, 'read');
    if (user?.role === 'viewer') level = minLevel(level, 'read');
    if (level === 'none') return denyAudit(user?.id ?? null);

    const sub = m.userFolder && user ? user.folderId : '';
    try { if (sub && level === 'write') await ensureDir(st, m, sub); } catch { return null; }
    audit(st, ip, exportName, cred, true, user?.id ?? null, anon);
    return { level, uid: anon ? cfg.anonUid : cred.uid, gid: anon ? cfg.anonGid : (cred.gid ?? cfg.anonGid), view: rooted(st, m, sub) };
  }

  // --- connexions ----------------------------------------------------------------------------------------------------------------
  function admit(st, ip) {
    if (st.deny?.any && st.deny.test(ip)) return false;
    if (st.allow?.any && !st.allow.test(ip)) return false;
    if (st.stats.active() >= st.cfg.maxConnections) return false;
    const per = st.cfg.connectionsPerMin;
    if (per > 0) {
      const now = Date.now(); const e = st.rate.get(ip);
      if (!e || now - e.t > 60_000) { if (st.rate.size > 5000) st.rate.clear(); st.rate.set(ip, { n: 1, t: now }); } else if (++e.n > per) return false;
    }
    return true;
  }
  function onSocket(st, socket, ip, portmap) {
    if (!st.server || !admit(st, ip)) { socket.destroy(); return; }
    st.conns.add(socket); st.stats.open();
    socket.once('close', () => { st.conns.delete(socket); st.stats.close(); });
    socket.setTimeout(30 * 60_000, () => socket.destroy());
    if (portmap) st.server.attachPortmap(socket); else st.server.attach(socket, ip);
  }
  function buildServer(st) {
    st.server = createNfsServer({
      secret: `${MOD}:${st.id}`,
      exports: () => st.cfg?.exports ?? [],
      authorize: (ip, cred, name) => authorize(st, ip, cred, name),
      tmpDir: os.tmpdir(),
      maxFileBytes: st.cfg.maxFileMb * 1024 * 1024,
      hooks: { read: (n) => st.stats.read(n), write: (n) => st.stats.write(n), op: () => st.stats.op() },
      log: ctx.logger,
      ports: () => ({ nfs: st.cfg?.port ?? 0, mount: st.cfg?.port ?? 0 }),
    });
  }

  // --- ports -------------------------------------------------------------------------------------------------------------------------
  const pmOwner = (id) => `${id}:portmap`;
  async function bindOne(owner, port, bindAddress, handler, current) {
    try {
      if (!current) return { listen: await ctx.listeners.bindTcp(owner, { port, bindAddress, handler }), error: null };
      if (!listening(current)) return { listen: await ctx.listeners.retry(owner), error: null };
      return { listen: current, error: null };
    } catch (e) { return { listen: null, error: typeof e?.code === 'string' ? e.code : 'BIND_FAILED' }; }
  }
  async function unbindAll(st) {
    await ctx.listeners.unbindTcp(st.id).catch(() => {});
    await ctx.listeners.unbindTcp(pmOwner(st.id)).catch(() => {});
    st.listen = null; st.pmListen = null;
  }

  // --- application de la configuration ---------------------------------------------------------------------------------------
  async function apply(instance) {
    const id = String(instance.id);
    const st = servers.get(id) ?? make(id);
    servers.set(id, st);
    const { cfg, errors } = readConfig(instance.config);
    st.name = instance.name; st.node = instance.satelliteId ? String(instance.satelliteId) : null;

    // Comptes OlogicOS de l'idmap : doivent exister et être actifs, jamais un compte de service seul. Dossier = identifiant stable.
    const users = new Map();
    if (cfg.authMode === 'idmap' && ctx.users?.resolve) {
      for (const uid of new Set(cfg.idmap.map((e) => e.userId))) {
        try {
          const u = await ctx.users.resolve(uid);
          if (u && u.isActive && !u.serviceOnly) users.set(uid, { id: uid, role: u.role ?? 'operator', folderId: `user-${uid}` });
        } catch { /* compte non résolu : aucun accès */ }
      }
    }
    const pol = policySignature(cfg, [...users.values()].map((u) => `${u.id}:${u.role}`).sort());
    if (st.polSig !== null && st.polSig !== pol) { for (const s of st.conns) s.destroy(); st.server?.flushAll().catch(() => {}); }
    if (st.polSig !== pol) dropSources(st);
    st.polSig = pol; st.userDirs.clear(); st.users = users;
    st.allow = ipMatcher(cfg.ipAllow); st.deny = ipMatcher(cfg.ipDeny);
    st.exAllow = new Map(cfg.exports.map((e) => [e.name, ipMatcher(e.ipAllow)]));
    st.exDeny = new Map(cfg.exports.map((e) => [e.name, ipMatcher(e.ipDeny)]));
    const prevMax = st.cfg?.maxFileMb;
    st.cfg = cfg; st.errors = errors;
    if (errors.length) { for (const s of st.conns) s.destroy(); await unbindAll(st); st.sig = null; st.bindError = 'INVALID_CONFIG'; st.pmError = null; return st; }
    if (!st.server || prevMax !== cfg.maxFileMb) buildServer(st);

    const sig = networkSignature(cfg);
    if (st.sig !== null && st.sig !== sig) { for (const s of st.conns) s.destroy(); await unbindAll(st); }
    const before = [st.bindError, st.pmError, st.sig, listening(st.listen), listening(st.pmListen)].join('|');
    const main = await bindOne(st.id, cfg.port, cfg.bindAddress, (socket, info) => onSocket(st, socket, info.clientIp, false), st.listen);
    st.listen = main.listen; st.bindError = main.error;
    if (cfg.portmapPort > 0) {
      const pm = await bindOne(pmOwner(st.id), cfg.portmapPort, cfg.bindAddress, (socket, info) => onSocket(st, socket, info.clientIp, true), st.pmListen);
      st.pmListen = pm.listen; st.pmError = pm.error;
    } else if (st.pmListen || st.pmError) { await ctx.listeners.unbindTcp(pmOwner(st.id)).catch(() => {}); st.pmListen = null; st.pmError = null; }
    st.sig = sig;
    if (before !== [st.bindError, st.pmError, st.sig, listening(st.listen), listening(st.pmListen)].join('|')) st.lastHealthAt = 0;
    return st;
  }

  // --- santé ---------------------------------------------------------------------------------------------------------------------------
  async function health(st, { force = false } = {}) {
    const now = Date.now();
    if (!force && now - st.lastHealthAt < HEALTH_EVERY_MS) return st.health;
    st.lastHealthAt = now;
    let status = 'ok'; const issues = []; const mounts = [];
    if (st.errors.length) { status = 'down'; issues.push(...st.errors); }
    else if (st.bindError) { status = 'down'; issues.push(st.bindError); }
    else if (st.listen?.tcp && !st.listen.tcp.listening) { status = 'down'; issues.push(st.listen.tcp.code ?? 'BIND_FAILED'); }
    if (!st.errors.length && st.cfg.portmapPort > 0 && (st.pmError || (st.pmListen?.tcp && !st.pmListen.tcp.listening))) {
      if (status === 'ok') status = 'degraded';
      issues.push(`PORTMAP_${st.pmError ?? st.pmListen?.tcp?.code ?? 'BIND_FAILED'}`);
    }
    if (!st.errors.length) {
      for (const m of st.cfg.exports) {
        let state = 'ok';
        try { await (await source(st, m.source)).stat(m.rootPath); } catch (e) {
          state = e?.code === 'NOT_FOUND' || e?.code === 'NOT_CONFIGURED' ? 'NOT_FOUND' : (['UNSUPPORTED', 'UNAVAILABLE', 'AUTH'].includes(e?.code) ? e.code : 'UNREACHABLE');
          st.sources.delete(m.source);
          if (status === 'ok') status = 'degraded';
          issues.push(`SOURCE_${state}`);
        }
        mounts.push({ name: m.name, state, access: m.access });
      }
    }
    st.health = { status, issues: [...new Set(issues)], mounts };
    return st.health;
  }

  function transitions(st, h) {
    const emit = (type, payload = {}, severity) => ctx.events.emit(`${MOD}.${type}`, { instanceId: st.id, ...payload }, { instanceId: st.id, severity });
    const flag = (name, on, up, down, payload) => {
      if (on && !st.flags.has(name)) { st.flags.add(name); emit(up, payload, 'warning'); } else if (!on && st.flags.has(name)) { st.flags.delete(name); if (down) emit(down, payload, 'info'); }
    };
    const bind = h.issues.find((i) => BIND_CODES.includes(i));
    flag('bind', !!bind, 'bind_failed', 'bind_recovered', { code: bind });
    flag('down', h.status === 'down' && !bind, 'server_down', 'server_recovered', { issues: h.issues });
    flag('source', h.issues.some((i) => i.startsWith('SOURCE_')), 'source_unreachable', 'source_recovered', { issues: h.issues.filter((i) => i.startsWith('SOURCE_')) });
  }

  async function flush(st, { all = false } = {}) {
    for (const doc of st.stats.drain({ all })) await db(st.id).collection('stats').insertOne({ ...doc, node: st.node ?? 'master' }).catch(() => {});
  }

  async function checkAuth(st) {
    const cur = st.stats.current();
    const th = Number(await ctx.getInstanceAlertThreshold(st.id, `${MOD}.access_denied`)) || 20;
    if (cur.authFail >= th && !st.flags.has('authf')) { st.flags.add('authf'); ctx.events.emit(`${MOD}.access_denied`, { instanceId: st.id, count: cur.authFail }, { instanceId: st.id, severity: 'warning' }); } else if (cur.authFail < th) st.flags.delete('authf');
  }

  return {
    init(c) { ctx = c; },
    servers,
    apply,
    authorize: (st, ip, cred, name) => authorize(st, ip, cred, name),
    async sync(instance) {
      const st = await apply(instance);
      const h = await health(st);
      transitions(st, h);
      await flush(st);
      await checkAuth(st);
      const live = st.stats.current();
      if (live.ops) ctx.events.emit(`${MOD}.stats`, { instanceId: st.id, connections: live.connections, readBytes: live.readBytes, writeBytes: live.writeBytes }, { instanceId: st.id, severity: 'info' });
      return { status: h.status === 'unknown' ? 'ok' : h.status };
    },
    async release(id, { forget = false } = {}) {
      const st = servers.get(String(id));
      if (!st) return;
      for (const s of st.conns) s.destroy();
      await st.server?.flushAll().catch(() => {});
      await unbindAll(st);
      await flush(st, { all: true }); dropSources(st); st.sig = null;
      if (forget) { await st.server?.dropAll().catch(() => {}); servers.delete(String(id)); }
    },
    get: (id) => servers.get(String(id)) ?? null,
    health: (st, o) => health(st, o),
    status(st) {
      const c = st.cfg;
      return {
        instanceId: st.id, name: st.name, node: st.node, state: st.health.status, issues: st.health.issues ?? [], errors: st.errors,
        port: c?.port ?? null, portmapPort: c?.portmapPort ?? null, bindAddress: c?.bindAddress ?? null, authMode: c?.authMode ?? null, squash: c?.squash ?? null,
        listening: listening(st.listen), listenCode: st.listen?.tcp?.code ?? st.bindError,
        exports: (st.health.mounts ?? []), connections: st.stats.active(),
      };
    },
    /** Ce que verrait un client : nom, droit configuré, source (réf.), dossier racine. Aucun secret ni IP. */
    exportsView(st) {
      return (st.cfg?.exports ?? []).map((m) => ({ name: m.name, path: `/${m.name}`, source: m.source, rootPath: m.rootPath, access: m.access, restricted: m.users.length > 0 || m.ipAllow.length > 0, userFolder: m.userFolder }));
    },
    /** Correspondances uid/gid → compte OlogicOS (identifiants seulement) et état du compte. */
    idmapView(st) {
      return (st.cfg?.idmap ?? []).map((e) => ({ uid: e.uid, gid: e.gid, userId: e.userId, active: st.users.has(e.userId), role: st.users.get(e.userId)?.role ?? null }));
    },
    async stats(id, { range = '24h' } = {}) {
      const [span, step] = RANGES[range] ?? RANGES['24h'];
      const docs = await db(String(id)).collection('stats').find({ ts: { $gte: new Date(Date.now() - span) } }).sort({ ts: 1 }).toArray();
      const st = servers.get(String(id));
      if (st) { docs.push(...st.stats.pending()); const cur = st.stats.current(); if (cur.ops || cur.connections) docs.push(cur); }
      return { range, stepMs: step, ...aggregate(docs, { stepMs: step }) };
    },
    async logs(id, { limit = 100, ok } = {}) {
      const f = {};
      if (typeof ok === 'boolean') f.ok = ok;
      return db(String(id)).collection('access').find(f).sort({ ts: -1 }).limit(Math.min(Math.max(limit, 1), 500)).toArray();
    },
  };
}
