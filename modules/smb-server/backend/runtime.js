import { createHash } from 'node:crypto';
import os from 'node:os';
import { readConfig, networkSignature, policySignature, ipMatcher } from './config.js';
import { createStats, aggregate } from './stats.js';
import { createLockout } from './lockout.js';
import { handleConnection } from './smb/connection.js';
import { ntHash } from './smb/crypto.js';

const MOD = 'smb-server';
const SOURCE_TTL_MS = 60_000;
const HEALTH_EVERY_MS = 30_000;
const RANGES = { '1h': [3_600_000, 60_000], '24h': [86_400_000, 900_000], '7d': [7 * 86_400_000, 3_600_000], '30d': [30 * 86_400_000, 21_600_000] };
// Comptes OlogicOS retenus : ceux listés + les membres actifs des groupes sélectionnés (dédoublonnés).
async function ologicosIds(ctx, cfg) {
  const ids = new Set(cfg.ologicosUsers);
  for (const gid of cfg.ologicosGroups ?? []) {
    try { for (const m of (await ctx.users.resolveGroup?.(gid))?.memberIds ?? []) ids.add(String(m)); } catch { /* groupe non résolu : aucun accès */ }
  }
  return [...ids];
}

export const RANGE_KEYS = Object.keys(RANGES);
const RANK = { none: 0, read: 1, write: 2 };
const minLevel = (a, b) => (RANK[a] <= RANK[b] ? a : b);
const BIND_CODES = ['PORT_IN_USE', 'PORT_DENIED', 'BIND_FAILED', 'PORT_TAKEN', 'PORT_PROTOCOL_MISMATCH', 'INVALID_PORT', 'INVALID_ADDRESS'];

/**
 * État d'exécution des serveurs SMB du module (un par instance) : écoute TCP du cœur (`ctx.listeners.bindTcp`), sources de fichiers
 * du nœud (`ctx.storage.open({ share: true, node })`), statistiques, comptes. Le job `sync` (10 s) rapproche l'état de la configuration.
 */
export function createRuntime() {
  const servers = new Map();
  const ports = new Map();
  let ctx = null;
  const db = (id) => ctx.db.forInstance(id);

  function make(id) {
    return {
      id, portKey: null, cfg: null, errors: [], node: null, name: '', sig: null, polSig: null, listen: null, bindError: null, hashes: new Map(), folderIds: new Map(), userDirs: new Set(), oloNames: [],
      sources: new Map(), health: { status: 'unknown', issues: [] }, lastHealthAt: 0, flags: new Set(),
      stats: createStats(), lockout: createLockout(), conns: new Set(), rate: new Map(), allow: null, deny: null,
    };
  }

  // --- sources de fichiers du nœud ------------------------------------------------------------------------------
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

  /** Vue d'un point de montage : sous-dossier racine appliqué, source rouverte de façon transparente quand son cache expire. */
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

  /** Crée `rootPath/sub` niveau par niveau (les pilotes ne créent pas récursivement). Mémorisé : un seul `stat` par dossier et par cycle de politique. */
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

  /** Points de montage visibles d'une identité, avec le droit effectif : min(montage, plafond de la source, invité). */
  async function mountsFor(st, principal) {
    const out = [];
    for (const m of st.cfg.mounts) {
      if (m.users.length && !(principal.user && m.users.some((u) => u.toLowerCase() === principal.user.toLowerCase()))) continue;
      let ceiling = 'read';
      try { ceiling = (await source(st, m.source)).access ?? 'read'; } catch { /* source injoignable : le montage reste listé en lecture, l'ouverture échouera */ }
      let level = minLevel(m.access, ceiling);
      if (principal.guest && !st.cfg.allowGuestWrite) level = minLevel(level, 'read');
      if (level === 'none') continue;
      let sub = '';
      if (m.userFolder) { // dossier propre à l'identité stable du compte (jamais le login, qui peut changer)
        sub = principal.user ? st.folderIds.get(principal.user.toLowerCase()) ?? '' : '';
        if (!sub) continue;
      }
      out.push({ name: m.name, level, open: async () => { if (sub && level === 'write') await ensureDir(st, m, sub); return rooted(st, m, sub); } });
    }
    return out;
  }

  // --- connexions -----------------------------------------------------------------------------------------------------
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

  /** Partage d'une instance pour une connexion (objet stable le temps de la connexion : les sessions y font référence). */
  function makeShare(st, ip) {
    const c = st.cfg;
    return {
      name: c.shareName, comment: st.name ?? '', authMode: c.authMode === 'guest' ? 'guest' : 'users', signing: c.signing,
      accounts: { hashOf: async (user) => st.hashes.get(String(user).toLowerCase()) ?? null },
      mounts: async (principal) => (st.cfg ? mountsFor(st, principal) : []),
      canAttempt: async (user) => st.lockout.allowed(user, ip),
      onAuth: ({ ok, user, guest, locked }) => {
        st.stats.auth({ ok, guest });
        if (user) { if (ok) st.lockout.success(user, ip); else if (!locked) st.lockout.failure(user, ip); }
        // Journal d'authentification : jamais de mot de passe ni de preuve ; l'IP sert à l'enquête (réservée aux admins à la lecture).
        db(st.id).collection('access').insertOne({ ts: new Date(), ip, user: user ?? null, ok: !!ok, guest: !!guest, locked: !!locked, node: st.node ?? 'master' }).catch(() => {});
      },
      hooks: { read: (n) => st.stats.read(n), write: (n) => st.stats.write(n), request: () => st.stats.op() },
    };
  }

  /** Instances d'un port, triées par identifiant ; en cas de nom de partage en double la première gagne. */
  function liveMembers(group) {
    const seen = new Set(); const out = [];
    for (const id of [...group.members].sort()) {
      const st = servers.get(id);
      if (!st?.cfg || st.errors.length) continue;
      const n = String(st.cfg.shareName).toLowerCase();
      if (seen.has(n)) continue;
      seen.add(n); out.push(st);
    }
    return out;
  }
  const duplicateShare = (st) => {
    const g = ports.get(st.portKey); if (!g || !st.cfg) return false;
    return !liveMembers(g).includes(st);
  };

  function onGroupSocket(group, socket, ip) {
    const admitted = liveMembers(group).filter((st) => admit(st, ip));
    if (!admitted.length) { socket.destroy(); return; }
    for (const st of admitted) {
      st.conns.add(socket); st.stats.open();
      socket.once('close', () => { st.conns.delete(socket); st.stats.close(); });
    }
    const first = admitted[0]; const c = first.cfg;
    const list = admitted.map((st) => makeShare(st, ip));
    handleConnection(socket, {
      serverName: c.serverName, domain: c.workgroup, shares: () => list,
      guid: createHash('sha256').update(`smb:${group.key}`).digest().subarray(0, 16),
      tmpDir: os.tmpdir(), clientIp: ip, log: ctx.logger,
      limits: { maxFileBytes: Math.max(...admitted.map((st) => st.cfg.maxFileMb)) * 1024 * 1024 },
    });
  }

  // --- ports partagés ---------------------------------------------------------------------------------------------
  // Plusieurs instances du même nœud peuvent partager un port (445) : `\\hôte\` liste alors leurs partages. Le cœur ne connaît qu'un
  // propriétaire par port : le module en désigne un (la plus petite instance), qui porte l'écoute pour tout le groupe. Le port n'est lié
  // que tant qu'au moins une instance valide l'utilise.
  let lock = Promise.resolve();
  const serial = (fn) => { const r = lock.then(fn, fn); lock = r.catch(() => {}); return r; };

  async function ensureBound(group) {
    const members = [...group.members].sort();
    if (!members.length) return;
    const wantOwner = members[0];
    if (group.owner && group.owner !== wantOwner) { await ctx.listeners.unbindTcp(group.owner).catch(() => {}); group.owner = null; group.listen = null; }
    try {
      if (!group.owner || !group.bound) {
        group.listen = await ctx.listeners.bindTcp(wantOwner, { port: group.port, bindAddress: group.bindAddress, handler: (socket, info) => onGroupSocket(group, socket, info.clientIp) });
        group.owner = wantOwner; group.bound = true; group.bindError = null;
      } else if (!listening(group.listen)) group.listen = await ctx.listeners.retry(group.owner);
      else group.bindError = null;
    } catch (e) { group.listen = null; group.bound = false; group.owner = null; group.bindError = typeof e?.code === 'string' ? e.code : 'BIND_FAILED'; }
    for (const id of group.members) { const m = servers.get(id); if (m) { m.listen = group.listen; m.bindError = group.bindError; } }
  }

  async function joinPort(st, cfg) {
    const key = `${cfg.bindAddress}|${cfg.port}`;
    if (st.portKey !== key) await leavePort(st);
    let g = ports.get(key);
    if (!g) { g = { key, port: cfg.port, bindAddress: cfg.bindAddress, members: new Set(), owner: null, bound: false, listen: null, bindError: null }; ports.set(key, g); }
    st.portKey = key; g.members.add(st.id);
    await serial(() => ensureBound(g));
  }

  async function leavePort(st) {
    const g = ports.get(st.portKey);
    st.portKey = null; st.listen = null;
    for (const sock of st.conns) sock.destroy();
    if (!g) return;
    g.members.delete(st.id);
    await serial(async () => {
      if (!g.members.size) { if (g.owner) await ctx.listeners.unbindTcp(g.owner).catch(() => {}); ports.delete(g.key); return; }
      if (g.owner === st.id) { await ctx.listeners.unbindTcp(st.id).catch(() => {}); g.owner = null; g.bound = false; g.listen = null; await ensureBound(g); }
    });
  }

  // --- application de la configuration ---------------------------------------------------------------------------
  const listening = (l) => !!l?.tcp?.listening;
  async function apply(instance) {
    const id = String(instance.id);
    const st = servers.get(id) ?? make(id);
    servers.set(id, st);
    const { cfg, errors } = readConfig(instance.config);
    st.name = instance.name; st.node = instance.satelliteId ? String(instance.satelliteId) : null;
    // Comptes OlogicOS : le compte doit exister et être actif ; mot de passe SMB = celui de sa fiche (hash NT chiffré par le cœur).
    const olo = new Map(); const fids = new Map();
    if (cfg.authMode === 'ologicos' && ctx.users?.resolve && ctx.users?.getNtHash) {
      for (const id of await ologicosIds(ctx, cfg)) {
        try {
          const u = await ctx.users.resolve(id);
          const login = u?.username ?? u?.email; // identifiant OlogicOS, ou l'email à défaut
          const hex = u && u.isActive && login ? await ctx.users.getNtHash(id) : null;
          if (hex) { olo.set(String(login).toLowerCase(), Buffer.from(hex, 'hex')); fids.set(String(login).toLowerCase(), `user-${id}`); }
        } catch { /* compte non résolu : aucun accès */ }
      }
    }
    const folderIds = new Map([...cfg.accounts.map((a) => [a.name.toLowerCase(), `acct-${a.name.toLowerCase()}`]), ...fids]);
    const oloSig = [...olo].map(([n, h]) => `${n}=${fids.get(n)}:${createHash('sha256').update(h).digest('hex').slice(0, 12)}`).sort();
    const pol = policySignature(cfg, oloSig);
    if (st.polSig !== null && st.polSig !== pol) for (const s of st.conns) s.destroy(); // la politique a changé : les sessions rouvrent avec la nouvelle
    if (st.polSig !== pol) dropSources(st);
    st.polSig = pol; st.userDirs.clear(); st.folderIds = folderIds;
    st.hashes = new Map([...cfg.accounts.map((a) => [a.name.toLowerCase(), ntHash(a.password)]), ...olo]);
    st.oloNames = [...olo.keys()];
    for (const a of cfg.accounts) a.password = ''; // le clair ne reste pas dans la configuration en mémoire
    st.allow = ipMatcher(cfg.ipAllow); st.deny = ipMatcher(cfg.ipDeny);
    st.cfg = cfg; st.errors = errors;
    if (errors.length) { await leavePort(st); st.sig = null; st.bindError = 'INVALID_CONFIG'; return st; }
    const sig = networkSignature(cfg);
    const before = [st.bindError, st.sig, listening(st.listen)].join('|');
    await joinPort(st, cfg);
    st.sig = sig;
    if (before !== [st.bindError, st.sig, listening(st.listen)].join('|')) st.lastHealthAt = 0;
    return st;
  }

  // --- santé ---------------------------------------------------------------------------------------------------------------
  async function health(st, { force = false } = {}) {
    const now = Date.now();
    if (!force && now - st.lastHealthAt < HEALTH_EVERY_MS) return st.health;
    st.lastHealthAt = now;
    let status = 'ok'; const issues = []; const mounts = [];
    if (st.errors.length) { status = 'down'; issues.push(...st.errors); }
    else if (duplicateShare(st)) { status = 'down'; issues.push('SHARE_NAME_DUPLICATE'); }
    else if (st.bindError) { status = 'down'; issues.push(st.bindError); }
    else if (st.listen?.tcp && !st.listen.tcp.listening) { status = 'down'; issues.push(st.listen.tcp.code ?? 'BIND_FAILED'); }
    if (!st.errors.length) {
      for (const m of st.cfg.mounts) {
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
    const th = Number(await ctx.getInstanceAlertThreshold(st.id, `${MOD}.auth_failures`)) || 20;
    if (cur.authFail >= th && !st.flags.has('authf')) { st.flags.add('authf'); ctx.events.emit(`${MOD}.auth_failures`, { instanceId: st.id, count: cur.authFail }, { instanceId: st.id, severity: 'warning' }); } else if (cur.authFail < th) st.flags.delete('authf');
  }

  return {
    init(c) { ctx = c; },
    servers,
    apply,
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
      if (st) await leavePort(st);
      if (st) { for (const s of st.conns) s.destroy(); await flush(st, { all: true }); dropSources(st); st.sig = null; st.listen = null; if (forget) servers.delete(String(id)); }
    },
    /** Le port est-il déjà porté par une autre instance du module (partage de port) ? */
    portShared: (cfg, id) => { const g = ports.get(`${cfg.bindAddress}|${cfg.port}`); return !!g && [...g.members].some((m) => m !== String(id)); },
    get: (id) => servers.get(String(id)) ?? null,
    health: (st, o) => health(st, o),
    status(st) {
      const c = st.cfg;
      return {
        instanceId: st.id, name: st.name, node: st.node, state: st.health.status, issues: st.health.issues ?? [], errors: st.errors,
        port: c?.port ?? null, bindAddress: c?.bindAddress ?? null, serverName: c?.serverName ?? null, shareName: c?.shareName ?? null,
        authMode: c?.authMode ?? null, listening: listening(st.listen), listenCode: st.listen?.tcp?.code ?? st.bindError,
        mounts: (st.health.mounts ?? []), connections: st.stats.active(),
      };
    },
    accountNames: (st) => [...(st.cfg?.accounts ?? []).map((a) => a.name), ...(st.oloNames ?? [])],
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
