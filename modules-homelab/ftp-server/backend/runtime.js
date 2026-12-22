import { createHash, timingSafeEqual, X509Certificate } from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import tls from 'node:tls';
import { readConfig, networkSignature, policySignature, ipMatcher } from './config.js';
import { createStats, aggregate } from './stats.js';
import { createLockout } from './lockout.js';
import { createPasvPool } from './pasv.js';
import { generateSelfSigned } from './selfsigned.js';
import { handleSession } from './ftp/session.js';

const MOD = 'ftp-server';
const SOURCE_TTL_MS = 60_000;
const HEALTH_EVERY_MS = 30_000;
const CERT_WARN_DAYS = 14;
const SELF_SIGNED_RENEW_DAYS = 30;
const MAX_VERIFY = 4; // vérifications argon2 simultanées (chaque mot de passe de portail coûte de la mémoire et du CPU)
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
const sha = (s) => createHash('sha256').update(String(s)).digest();
const DUMMY = sha('ologicos-ftp-dummy');
const stripV6 = (ip) => String(ip ?? '').replace(/^::ffff:/i, '');

/** Processus en conteneur : l'adresse locale de la connexion n'est alors pas celle de l'hôte. */
const inContainer = () => { try { return fs.existsSync('/.dockerenv'); } catch { return false; } };

/**
 * État d'exécution des serveurs FTP du module (un par instance) : écoute du cœur (`ctx.listeners.bindTcp`), pool de ports passifs,
 * sources de fichiers du nœud (`ctx.storage.open({ share: true, node })`), statistiques, comptes. Le job `sync` (10 s) rapproche l'état de la configuration.
 */
export function createRuntime() {
  const servers = new Map();
  let ctx = null;
  let verifying = 0;
  const db = (id) => ctx.db.forInstance(id);

  function make(id) {
    return {
      id, cfg: null, errors: [], node: null, name: '', sig: null, polSig: null, listen: null, bindError: null, pool: null,
      volatileCert: null, accounts: new Map(), olo: new Map(), folderIds: new Map(), userDirs: new Set(), oloNames: [], secure: null, certNotAfter: null, publicIp: null,
      sources: new Map(), health: { status: 'unknown', issues: [] }, lastHealthAt: 0, flags: new Set(),
      stats: createStats(), lockout: createLockout(), conns: new Set(), perIp: new Map(), rate: new Map(), allow: null, deny: null,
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

  /** Vue d'un montage : sous-dossier racine appliqué, source rouverte de façon transparente quand son cache expire. */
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

  /** Montages visibles d'une identité (liste plate, l'arbre est construit par le moteur), droit effectif = min(montage, plafond source, invité). */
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
      if (m.userFolder) { // dossier propre à l'identité stable du compte (jamais le login) ; invité exclu
        sub = principal.user && !principal.guest ? st.folderIds.get(principal.user.toLowerCase()) ?? '' : '';
        if (!sub) continue;
      }
      out.push({ path: m.path, level, open: async () => { if (sub && level === 'write') await ensureDir(st, m, sub); return rooted(st, m, sub); } });
    }
    return out;
  }

  // --- authentification -------------------------------------------------------------------------------------------
  function authenticator(st, ip) {
    const record = ({ ok, user, guest, locked, reason }) => {
      st.stats.auth({ ok, guest });
      if (user && !guest) { if (ok) st.lockout.success(user, ip); else if (!locked) st.lockout.failure(user, ip); }
      // Journal d'authentification : jamais de mot de passe ; l'IP sert à l'enquête (réservée aux admins à la lecture).
      db(st.id).collection('access').insertOne({ ts: new Date(), ip, user: user ?? null, ok: !!ok, guest: !!guest, locked: !!locked, reason: ok ? null : (reason ?? null), node: st.node ?? 'master' }).catch(() => {});
    };
    return async (user, pass) => {
      const c = st.cfg;
      if (c.authMode === 'guest') { record({ ok: true, guest: true, user: null }); return { ok: true, principal: { user: null, guest: true } }; }
      const key = user.toLowerCase();
      if (!st.lockout.allowed(key, ip)) { record({ ok: false, user: key, locked: true, reason: 'LOCKED' }); return { ok: false }; }
      let ok = false; let name = user; let reason = null;
      const local = st.accounts.get(key);
      if (local) { ok = timingSafeEqual(sha(pass), local.digest); name = local.name; if (!ok) reason = 'BAD_PASSWORD'; } else if (st.olo.has(key)) {
        if (verifying < MAX_VERIFY) {
          verifying++;
          try { const r = await ctx.users.verifyPassword(st.olo.get(key).id, pass, { allowTwoFactor: c.allowTwoFactor }); ok = r?.ok === true; if (!ok) reason = r?.reason ?? 'BAD_PASSWORD'; } catch { ok = false; reason = 'UNAVAILABLE'; } finally { verifying--; }
        } else reason = 'BUSY';
        name = st.olo.get(key).login;
      } else { timingSafeEqual(sha(pass), DUMMY); reason = 'UNKNOWN_USER'; } // compte inconnu (ou absent de la liste autorisée) : même travail qu'un compte connu
      record({ ok, user: key, reason });
      if (!ok) { await new Promise((r) => setTimeout(r, 300)); return { ok: false }; }
      return { ok: true, principal: { user: name, guest: false } };
    };
  }

  // --- connexions -----------------------------------------------------------------------------------------------------
  function admit(st, ip) {
    if (st.deny?.any && st.deny.test(ip)) return false;
    if (st.allow?.any && !st.allow.test(ip)) return false;
    if (st.stats.active() >= st.cfg.maxConnections) return false;
    if (st.cfg.maxPerIp > 0 && (st.perIp.get(ip) ?? 0) >= st.cfg.maxPerIp) return false;
    const per = st.cfg.connectionsPerMin;
    if (per > 0) {
      const now = Date.now(); const e = st.rate.get(ip);
      if (!e || now - e.t > 60_000) { if (st.rate.size > 5000) st.rate.clear(); st.rate.set(ip, { n: 1, t: now }); } else if (++e.n > per) return false;
    }
    return true;
  }

  function onSocket(st, socket, rawIp) {
    const ip = stripV6(rawIp);
    const c = st.cfg;
    if (!c || st.errors.length || !admit(st, ip)) { socket.end('421 Service not available.\r\n'); socket.destroy(); return; }
    st.conns.add(socket); st.stats.open(); st.perIp.set(ip, (st.perIp.get(ip) ?? 0) + 1);
    socket.once('close', () => {
      st.conns.delete(socket); st.stats.close();
      const n = (st.perIp.get(ip) ?? 1) - 1; if (n <= 0) st.perIp.delete(ip); else st.perIp.set(ip, n);
    });
    const secure = st.secure;
    handleSession(socket, {
      clientIp: ip, banner: c.banner, log: ctx.logger, tmpDir: os.tmpdir(),
      tls: { mode: secure ? c.tlsMode : 'off', upgrade: secure ? (s) => new tls.TLSSocket(s, { isServer: true, secureContext: secure, minVersion: 'TLSv1.2' }) : undefined },
      anonymous: c.authMode === 'guest',
      authenticate: authenticator(st, ip),
      mounts: (principal) => mountsFor(st, principal),
      pasv: { open: async (clientIp) => { const r = await st.pool.open(clientIp); if (r && !r.host) r.host = stripV6(socket.localAddress); return r; } },
      limits: { maxFileBytes: c.maxFileMb * 1024 * 1024, idleMs: c.idleTimeoutSec * 1000 },
      hooks: { read: (n) => st.stats.read(n), write: (n) => st.stats.write(n), request: () => st.stats.op() },
    });
  }

  // --- écoute -----------------------------------------------------------------------------------------------------------
  const listening = (l) => !!l?.tcp?.listening;
  async function bind(st, cfg) {
    try {
      if (!st.bound) {
        st.listen = await ctx.listeners.bindTcp(st.id, { port: cfg.port, bindAddress: cfg.bindAddress, handler: (socket, info) => onSocket(st, socket, info.clientIp) });
        st.bound = true; st.bindError = null;
      } else if (!listening(st.listen)) st.listen = await ctx.listeners.retry(st.id);
      else st.bindError = null;
    } catch (e) { st.listen = null; st.bound = false; st.bindError = typeof e?.code === 'string' ? e.code : 'BIND_FAILED'; }
  }
  async function unbind(st) {
    for (const s of st.conns) s.destroy();
    await st.pool?.closeAll();
    if (st.bound) await ctx.listeners.unbindTcp(st.id).catch(() => {});
    st.bound = false; st.listen = null;
  }

  // --- certificat auto-signé -------------------------------------------------------------------------------------
  // Stocké chiffré (AAD `ftpcert:<instance>`) dans la collection `certs` de l'instance ; sur un satellite (aucune clé maîtresse locale)
  // il reste en mémoire et est régénéré au redémarrage. Renouvelé automatiquement à moins de 30 jours de l'échéance.
  const daysLeft = (pem) => { try { return (new Date(new X509Certificate(pem).validTo) - Date.now()) / 86_400_000; } catch { return -1; } };
  async function loadSelfSigned(st, cfg, { regenerate = false } = {}) {
    const col = db(st.id).collection('certs');
    const fresh = (c) => c && daysLeft(c.certificatePem) > SELF_SIGNED_RENEW_DAYS;
    if (!regenerate && fresh(st.volatileCert)) return st.volatileCert;
    st.volatileCert = null;
    if (!regenerate) {
      const doc = await col.findOne({ key: 'selfsigned' }).catch(() => null);
      if (doc?.payload) { try { const c = JSON.parse(ctx.crypto.decrypt(doc.payload, `ftpcert:${st.id}`)); if (fresh(c)) return c; } catch { /* régénéré */ } }
    }
    const hosts = [...new Set([cfg.publicHost, st.publicIp, 'localhost'].filter(Boolean))];
    const gen = await generateSelfSigned({ hosts });
    const c = { certificatePem: gen.certificatePem, privateKeyPem: gen.privateKeyPem };
    try { await col.updateOne({ key: 'selfsigned' }, { $set: { payload: ctx.crypto.encrypt(JSON.stringify(c), `ftpcert:${st.id}`), notAfter: gen.notAfter, createdAt: new Date() } }, { upsert: true }); } catch { st.volatileCert = c; }
    return c;
  }

  // --- application de la configuration ---------------------------------------------------------------------------
  async function apply(instance, { regenerateCert = false } = {}) {
    const id = String(instance.id);
    const st = servers.get(id) ?? make(id);
    servers.set(id, st);
    st.pool ??= createPasvPool(ctx, id);
    const { cfg, errors } = readConfig(instance.config);
    st.name = instance.name; st.node = instance.satelliteId ? String(instance.satelliteId) : null;
    // Comptes OlogicOS : le compte doit exister et être actif ; le mot de passe est celui du portail, vérifié par le cœur à chaque connexion.
    const olo = new Map(); const fids = new Map();
    if (cfg.authMode === 'ologicos' && ctx.users?.resolve && ctx.users?.verifyPassword) {
      for (const uid of await ologicosIds(ctx, cfg)) {
        try {
          const u = await ctx.users.resolve(uid);
          const login = u?.username ?? u?.email;
          if (u && u.isActive && login) { olo.set(String(login).toLowerCase(), { id: uid, login: String(login) }); fids.set(String(login).toLowerCase(), `user-${uid}`); }
        } catch { /* compte non résolu : aucun accès */ }
      }
    } else if (cfg.authMode === 'ologicos') errors.push('OLOGICOS_UNAVAILABLE');
    const folderIds = new Map([...cfg.accounts.map((a) => [a.name.toLowerCase(), `acct-${a.name.toLowerCase()}`]), ...fids]);
    // Adresse annoncée en PASV : IPv4 fixe, ou nom résolu ; à défaut l'adresse locale de la connexion de contrôle.
    // Priorité : réglage de l'instance, puis OLOGICOS_PUBLIC_HOST du processus (satellite Docker : l'adresse de l'hôte, propre à chaque nœud).
    const announce = cfg.publicHost || String(process.env.OLOGICOS_PUBLIC_HOST ?? '').trim();
    let host = null;
    if (net.isIPv4(announce)) host = announce;
    else if (announce && !net.isIP(announce)) { try { host = (await dns.lookup(announce, { family: 4 })).address; } catch { host = st.publicIp; } }
    st.publicIp = host;
    // TLS : certificat du coffre-fort ou auto-signé ; contexte reconstruit à chaque `apply`, jamais journalisé ; illisible = configuration invalide.
    let secure = null; let notAfter = null;
    if (cfg.tlsMode !== 'off' && !errors.length) {
      try {
        if (cfg.tlsSource === 'selfsigned') { const c = await loadSelfSigned(st, cfg, { regenerate: regenerateCert }); cfg.certificatePem = c.certificatePem; cfg.privateKeyPem = c.privateKeyPem; cfg.passphrase = ''; }
        secure = tls.createSecureContext({ cert: cfg.certificatePem, key: cfg.privateKeyPem, passphrase: cfg.passphrase || undefined, minVersion: 'TLSv1.2' });
        notAfter = new Date(new X509Certificate(cfg.certificatePem).validTo);
      } catch { errors.push('TLS_CERT_INVALID'); }
    }
    const pol = policySignature(cfg, [...olo].map(([n, v]) => `${n}=${v.id}`).sort());
    if (st.polSig !== null && st.polSig !== pol) for (const s of st.conns) s.destroy(); // la politique a changé : les sessions rouvrent avec la nouvelle
    if (st.polSig !== pol) dropSources(st);
    st.polSig = pol; st.userDirs.clear(); st.folderIds = folderIds;
    st.accounts = new Map(cfg.accounts.map((a) => [a.name.toLowerCase(), { name: a.name, digest: sha(a.password) }]));
    st.olo = olo; st.oloNames = [...olo.values()].map((v) => v.login);
    for (const a of cfg.accounts) a.password = ''; // le clair ne reste pas dans la configuration en mémoire
    st.allow = ipMatcher(cfg.ipAllow); st.deny = ipMatcher(cfg.ipDeny);
    st.cfg = cfg; st.errors = [...new Set(errors)]; st.secure = secure; st.certNotAfter = notAfter;
    st.pool.configure({ min: cfg.passiveMinPort, max: cfg.passiveMaxPort, bindAddress: cfg.bindAddress, host });
    if (st.errors.length) { await unbind(st); st.sig = null; st.bindError = 'INVALID_CONFIG'; return st; }
    const sig = networkSignature(cfg);
    if (st.sig !== null && st.sig !== sig) await unbind(st);
    const before = [st.bindError, st.sig, listening(st.listen)].join('|');
    await bind(st, cfg);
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
    else if (st.bindError) { status = 'down'; issues.push(st.bindError); }
    else if (st.listen?.tcp && !st.listen.tcp.listening) { status = 'down'; issues.push(st.listen.tcp.code ?? 'BIND_FAILED'); }
    if (!st.errors.length) {
      // Aucune adresse PASV configurée alors que l'adresse locale est celle d'un conteneur/réseau interne : les clients PASV ne pourront pas se connecter.
      if (!st.publicIp && inContainer()) { if (status === 'ok') status = 'degraded'; issues.push('PASV_ADDRESS_UNSET'); }
      if (st.certNotAfter) {
        const days = (st.certNotAfter - now) / 86_400_000;
        if (days < 0) { if (status === 'ok') status = 'degraded'; issues.push('CERT_EXPIRED'); } else if (days < CERT_WARN_DAYS) { if (status === 'ok') status = 'degraded'; issues.push('CERT_EXPIRING'); }
      }
      for (const m of st.cfg.mounts) {
        let state = 'ok';
        try { await (await source(st, m.source)).stat(m.rootPath); } catch (e) {
          state = e?.code === 'NOT_FOUND' || e?.code === 'NOT_CONFIGURED' ? 'NOT_FOUND' : (['UNSUPPORTED', 'UNAVAILABLE', 'AUTH'].includes(e?.code) ? e.code : 'UNREACHABLE');
          st.sources.delete(m.source);
          if (status === 'ok') status = 'degraded';
          issues.push(`SOURCE_${state}`);
        }
        mounts.push({ name: `/${m.name}`, state, access: m.access, userFolder: m.userFolder });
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
    const bind2 = h.issues.find((i) => BIND_CODES.includes(i));
    flag('bind', !!bind2, 'bind_failed', 'bind_recovered', { code: bind2 });
    flag('down', h.status === 'down' && !bind2, 'server_down', 'server_recovered', { issues: h.issues });
    flag('source', h.issues.some((i) => i.startsWith('SOURCE_')), 'source_unreachable', 'source_recovered', { issues: h.issues.filter((i) => i.startsWith('SOURCE_')) });
    flag('cert', h.issues.some((i) => i === 'CERT_EXPIRING' || i === 'CERT_EXPIRED'), 'cert_expiring', null, { expired: h.issues.includes('CERT_EXPIRED'), notAfter: st.certNotAfter?.toISOString() ?? null });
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
    async regenerateCert(instance) { const st = await apply(instance, { regenerateCert: true }); await health(st, { force: true }); return st; },
    async release(id, { forget = false } = {}) {
      const st = servers.get(String(id));
      if (!st) return;
      await unbind(st);
      await flush(st, { all: true }); dropSources(st); st.sig = null;
      if (forget) servers.delete(String(id));
    },
    get: (id) => servers.get(String(id)) ?? null,
    health: (st, o) => health(st, o),
    status(st) {
      const c = st.cfg;
      return {
        instanceId: st.id, name: st.name, node: st.node, state: st.health.status, issues: st.health.issues ?? [], errors: st.errors,
        port: c?.port ?? null, bindAddress: c?.bindAddress ?? null, authMode: c?.authMode ?? null, tlsMode: c?.tlsMode ?? null,
        passiveRange: c ? [c.passiveMinPort, c.passiveMaxPort] : null, passiveActive: st.pool?.active ?? 0, publicHost: c?.publicHost || null,
        certNotAfter: st.certNotAfter ? st.certNotAfter.toISOString() : null, tlsSource: c?.tlsSource ?? null,
        listening: listening(st.listen), listenCode: st.listen?.tcp?.code ?? st.bindError,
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
