import { createHash, timingSafeEqual } from 'node:crypto';
import os from 'node:os';
import { readConfig, networkSignature, policySignature, ipMatcher } from './config.js';
import { createStats, aggregate } from './stats.js';
import { createLockout } from './lockout.js';
import { createTree, resolvePath, VfsError } from './sftp/vfs.js';

const MOD = 'sftp-server';
const SOURCE_TTL_MS = 60_000;
const HEALTH_EVERY_MS = 30_000;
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
const DUMMY = sha('ologicos-sftp-dummy');
const stripV6 = (ip) => String(ip ?? '').replace(/^::ffff:/i, '');

/**
 * État d'exécution des serveurs SFTP du module (un par instance) : écoute du cœur (`ctx.listeners.bindTcp`) + protocole SSH/SFTP du cœur (`ctx.sshServer`),
 * sources de fichiers du nœud (`ctx.storage.open({ share: true, node })`), statistiques, comptes. Le job `sync` (10 s) rapproche l'état de la configuration.
 */
export function createRuntime() {
  const servers = new Map();
  let ctx = null;
  let verifying = 0;
  const db = (id) => ctx.db.forInstance(id);

  function make(id) {
    return {
      id, cfg: null, errors: [], node: null, name: '', sig: null, polSig: null, listen: null, bindError: null, ssh: null, sshSig: null,
      pending: null, hostFp: null, hostKey: null, accounts: new Map(), keys: new Map(), olo: new Map(), folderIds: new Map(), userDirs: new Set(), oloNames: [],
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
      if (level === 'none') continue;
      let sub = '';
      if (m.userFolder) { // dossier propre à l'identité stable du compte (jamais le login) ; invité exclu
        sub = principal.user ? st.folderIds.get(principal.user.toLowerCase()) ?? '' : '';
        if (!sub) continue;
      }
      out.push({ path: m.path, level, open: async () => { if (sub && level === 'write') await ensureDir(st, m, sub); return rooted(st, m, sub); } });
    }
    return out;
  }

  // --- authentification -------------------------------------------------------------------------------------------
  /**
   * Retourne la fonction passée au cœur : `{ username, method, password?, key?, probe?, verified?, clientIp }` → identité | null.
   * Un sondage de clé (`probe`) ne laisse aucune trace et ne compte pas pour le verrouillage ; la preuve de possession (signature) est vérifiée par le cœur.
   */
  function authenticator(st) {
    const record = (ip, { ok, user, locked, reason, method }) => {
      st.stats.auth({ ok, guest: false });
      if (user) { if (ok) st.lockout.success(user, ip); else if (!locked) st.lockout.failure(user, ip); }
      // Journal d'authentification : jamais de mot de passe ni de clé ; l'IP sert à l'enquête (réservée aux admins à la lecture).
      db(st.id).collection('access').insertOne({ ts: new Date(), ip, user: user ?? null, ok: !!ok, guest: false, locked: !!locked, method, reason: ok ? null : (reason ?? null), node: st.node ?? 'master' }).catch(() => {});
    };
    return async ({ username, method, password, key, probe, verified, clientIp }) => {
      const c = st.cfg;
      if (!c || st.errors.length) return null;
      const ip = stripV6(clientIp);
      const name = String(username ?? '');
      const lower = name.toLowerCase();
      const wanted = method === 'password' ? ['both', 'password'] : ['both', 'publickey'];
      if (!wanted.includes(c.allowedMethods)) { if (!probe) record(ip, { ok: false, user: lower, reason: 'METHOD_DISABLED', method }); return null; }
      const local = st.accounts.get(lower);
      const olo = st.olo.get(lower);
      if (!st.lockout.allowed(lower, ip)) { if (!probe) record(ip, { ok: false, user: lower, locked: true, reason: 'LOCKED', method }); return null; }

      if (method === 'publickey') {
        const lines = [...(st.keys.get(lower) ?? []), ...(olo ? olo.keys : [])];
        const match = lines.length > 0 && ctx.sshServer.publicKeyMatches(lines, key.blob);
        if (probe) {
          if (match) return { user: local?.name ?? olo?.login ?? name };
          // Sondage refusé : journal seulement (ni statistiques, ni verrou : un agent SSH essaie plusieurs clés avant la bonne).
          db(st.id).collection('access').insertOne({ ts: new Date(), ip, user: lower, ok: false, guest: false, locked: false, method, reason: 'KEY_REFUSED', node: st.node ?? 'master' }).catch(() => {});
          return null;
        }
        if (!verified) { record(ip, { ok: false, user: lower, reason: 'BAD_SIGNATURE', method }); await new Promise((r) => setTimeout(r, 300)); return null; }
        let ok = match; let reason = match ? null : 'KEY_REFUSED';
        // Compte du portail seul (pas d'entrée locale de même nom) : 2FA refusé sauf option explicite, comme pour le mot de passe.
        if (ok && !local && olo && olo.twoFactor && !c.allowTwoFactor) { ok = false; reason = 'TWO_FACTOR'; }
        record(ip, { ok, user: lower, reason, method });
        if (!ok) { await new Promise((r) => setTimeout(r, 300)); return null; }
        return { user: local?.name ?? olo?.login ?? name };
      }

      // mot de passe
      const pass = String(password ?? '');
      let ok = false; let reason = null; let shown = name;
      if (local?.digest) { ok = timingSafeEqual(sha(pass), local.digest); shown = local.name; if (!ok) reason = 'BAD_PASSWORD'; } else if (olo) {
        if (verifying < MAX_VERIFY) {
          verifying++;
          try { const r = await ctx.users.verifyPassword(olo.id, pass, { allowTwoFactor: c.allowTwoFactor }); ok = r?.ok === true; if (!ok) reason = r?.reason ?? 'BAD_PASSWORD'; } catch { ok = false; reason = 'UNAVAILABLE'; } finally { verifying--; }
        } else reason = 'BUSY';
        shown = olo.login;
      } else { timingSafeEqual(sha(pass), DUMMY); reason = 'UNKNOWN_USER'; } // compte inconnu : même travail qu'un compte connu
      record(ip, { ok, user: lower, reason, method });
      if (!ok) { await new Promise((r) => setTimeout(r, 300)); return null; }
      return { user: shown };
    };
  }

  /** Vue de fichiers d'une identité pour le cœur : chemins absolus normalisés → arbre de montages (construit à la première utilisation de la session). */
  function vfsFor(st, principal) {
    let treeP = null;
    const tree = () => (treeP ??= mountsFor(st, principal).then(createTree));
    const segs = (p) => resolvePath([], p);
    const missing = () => Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
    return {
      stat: async (p) => (await tree()).stat(segs(p)),
      list: async (p) => (await tree()).listDir(segs(p)),
      async read(p, opts) {
        const t = await tree(); const s = segs(p);
        const e = await t.stat(s);
        if (e.type === 'dir') throw missing();
        const { h, rel } = await t.handleOf(s);
        return h.read(rel, opts);
      },
      async checkWrite(p) { (await tree()).target(segs(p)); },
      async write(p, stream, opts) { const { m, rel } = (await tree()).target(segs(p)); return (await m.open()).write(rel, stream, opts); },
      async mkdir(p) { const { m, rel } = (await tree()).target(segs(p)); await (await m.open()).mkdir(rel); },
      async remove(p) {
        const t = await tree(); const s = segs(p);
        const e = await t.stat(s);
        if (e.type === 'dir') throw new VfsError('IS_DIR');
        const { m, rel } = t.target(s); await (await m.open()).remove(rel);
      },
      async rmdir(p) {
        const t = await tree(); const s = segs(p);
        const e = await t.stat(s);
        if (e.type !== 'dir') throw new VfsError('NOT_DIR');
        const { m, rel } = t.target(s); await (await m.open()).remove(rel); // sans `recursive` : dossier non vide refusé par le pilote
      },
      async rename(a, b) { const r = (await tree()).rename(segs(a), segs(b)); await (await r.m.open()).rename(r.from, r.to); },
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
    if (!st.cfg || st.errors.length || !st.ssh || !admit(st, ip)) { socket.destroy(); return; }
    st.conns.add(socket); st.stats.open(); st.perIp.set(ip, (st.perIp.get(ip) ?? 0) + 1);
    socket.once('close', () => {
      st.conns.delete(socket); st.stats.close();
      const n = (st.perIp.get(ip) ?? 1) - 1; if (n <= 0) st.perIp.delete(ip); else st.perIp.set(ip, n);
    });
    socket.on('error', () => {});
    st.ssh.handle(socket);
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
    if (st.bound) await ctx.listeners.unbindTcp(st.id).catch(() => {});
    st.bound = false; st.listen = null;
  }

  // --- clé d'hôte --------------------------------------------------------------------------------------------------
  // `generated` : ed25519 créée au premier démarrage puis conservée dans la configuration de l'instance (`hostKeyPem`, secret chiffré par le cœur) :
  // tous les nœuds d'une instance répliquée ou en bascule présentent ainsi la même empreinte. `vault` : clé du coffre-fort (même champ, lié au slot).
  // `st.pending` garde la clé fraîchement créée tant que la configuration relue n'en est pas à jour (évite un retour à l'ancienne clé ;
  // si deux nœuds créent en même temps, la dernière écrite l'emporte et chacun converge au plus tard à l'expiration).
  async function loadHostKey(st, cfg, { regenerate = false } = {}) {
    if (cfg.hostKeySource === 'vault') return { key: cfg.hostKeyPem, passphrase: cfg.hostKeyPassphrase || undefined };
    const p = st.pending;
    if (p && cfg.hostKeyPem === p.pem) st.pending = null;
    else if (p && Date.now() < p.until && !regenerate) return { key: p.pem };
    if (!regenerate && cfg.hostKeyPem && ctx.sshServer.fingerprint(cfg.hostKeyPem)) return { key: cfg.hostKeyPem };
    const pem = ctx.sshServer.generateHostKey();
    st.pending = { pem, until: Date.now() + 60_000 };
    try { await ctx.instances.update(String(st.id), { config: { hostKeyPem: pem } }); } catch { /* clé volatile : régénérée au prochain démarrage */ }
    return { key: pem };
  }

  // --- application de la configuration ---------------------------------------------------------------------------
  async function apply(instance, { regenerateKey = false } = {}) {
    const id = String(instance.id);
    const st = servers.get(id) ?? make(id);
    servers.set(id, st);
    const { cfg, errors } = readConfig(instance.config);
    st.name = instance.name; st.node = instance.satelliteId ? String(instance.satelliteId) : null;
    if (!ctx.sshServer) errors.push('SSH_UNAVAILABLE');
    // Clés publiques des comptes locaux : validées par le cœur (types admis, RSA >= 2048 bits) ; une ligne invalide rend la configuration invalide.
    const keys = new Map();
    for (const a of cfg.accountKeys) {
      const lines = [];
      for (const l of a.keys) { const p = ctx.sshServer?.parsePublicKey(l); if (p) lines.push(p.line); else errors.push('ACCOUNT_KEY'); }
      keys.set(a.name.toLowerCase(), lines);
    }
    // Comptes OlogicOS : le compte doit exister et être actif ; mot de passe = celui du portail (vérifié par le cœur), clés = celles de son profil.
    const olo = new Map(); const fids = new Map();
    if (cfg.authMode === 'ologicos' && ctx.users?.resolve && ctx.users?.verifyPassword) {
      for (const uid of await ologicosIds(ctx, cfg)) {
        try {
          const u = await ctx.users.resolve(uid);
          const login = u?.username ?? u?.email;
          if (u && u.isActive && login) {
            olo.set(String(login).toLowerCase(), { id: uid, login: String(login), keys: (u.sshPublicKeys ?? []).map((l) => ctx.sshServer?.parsePublicKey(l)?.line).filter(Boolean), twoFactor: u.twoFactorEnabled === true });
            fids.set(String(login).toLowerCase(), `user-${uid}`);
          }
        } catch { /* compte non résolu : aucun accès */ }
      }
    } else if (cfg.authMode === 'ologicos') errors.push('OLOGICOS_UNAVAILABLE');
    const names = new Set([...cfg.accounts.map((a) => a.name), ...cfg.accountKeys.map((a) => a.name)]);
    const folderIds = new Map([...[...names].map((n) => [n.toLowerCase(), `acct-${n.toLowerCase()}`]), ...fids]);
    // Clé d'hôte : illisible = configuration invalide (jamais journalisée).
    let hostKey = null; let hostFp = null;
    if (!errors.length) {
      try {
        hostKey = await loadHostKey(st, cfg, { regenerate: regenerateKey });
        hostFp = ctx.sshServer.fingerprint(hostKey.key, hostKey.passphrase);
        if (!hostFp) throw new Error('HOSTKEY');
      } catch { errors.push('HOSTKEY_INVALID'); hostKey = null; }
    }
    const pol = policySignature(cfg, [...olo].map(([n, v]) => `${n}=${v.id}`).sort());
    if (st.polSig !== null && st.polSig !== pol) for (const s of st.conns) s.destroy(); // la politique a changé : les sessions rouvrent avec la nouvelle
    if (st.polSig !== pol) dropSources(st);
    st.polSig = pol; st.userDirs.clear(); st.folderIds = folderIds;
    st.accounts = new Map(cfg.accounts.map((a) => [a.name.toLowerCase(), { name: a.name, digest: sha(a.password) }]));
    for (const n of names) if (!st.accounts.has(n.toLowerCase())) st.accounts.set(n.toLowerCase(), { name: n, digest: null }); // compte à clé seule : pas de mot de passe
    st.keys = keys; st.olo = olo; st.oloNames = [...olo.values()].map((v) => v.login);
    for (const a of cfg.accounts) a.password = ''; // le clair ne reste pas dans la configuration en mémoire
    st.allow = ipMatcher(cfg.ipAllow); st.deny = ipMatcher(cfg.ipDeny);
    st.cfg = cfg; st.errors = [...new Set(errors)];
    // Serveur SSH du cœur : recréé quand la clé d'hôte ou une limite change (les connexions ouvertes sont fermées).
    const sshSig = hostKey ? `${hostFp}|${cfg.idleTimeoutSec}|${cfg.maxFileMb}|${cfg.banner}` : null;
    if (st.sshSig !== sshSig) {
      st.ssh?.closeAll(); st.ssh = null;
      if (hostKey) {
        st.ssh = ctx.sshServer.create({
          hostKeys: [hostKey.passphrase ? { key: hostKey.key, passphrase: hostKey.passphrase } : hostKey.key], ident: cfg.banner,
          authenticate: authenticator(st), vfs: (principal) => vfsFor(st, principal),
          limits: { idleMs: cfg.idleTimeoutSec * 1000, maxFileBytes: cfg.maxFileMb * 1024 * 1024, tmpDir: os.tmpdir() },
          hooks: { read: (n) => st.stats.read(n), write: (n) => st.stats.write(n), request: () => st.stats.op() }, log: ctx.logger,
        });
      }
      if (st.hostFp && hostFp && st.hostFp !== hostFp) ctx.events.emit(`${MOD}.hostkey_changed`, { instanceId: st.id, fingerprint: hostFp }, { instanceId: st.id, severity: 'warning', persist: true });
      st.sshSig = sshSig;
    }
    st.hostKey = hostFp ? { fingerprint: hostFp, source: cfg.hostKeySource } : null;
    if (hostFp) st.hostFp = hostFp;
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
    async regenerateHostKey(instance) { const st = await apply(instance, { regenerateKey: true }); await health(st, { force: true }); return st; },
    async release(id, { forget = false } = {}) {
      const st = servers.get(String(id));
      if (!st) return;
      await unbind(st);
      st.ssh?.closeAll(); st.ssh = null; st.sshSig = null;
      await flush(st, { all: true }); dropSources(st); st.sig = null;
      if (forget) servers.delete(String(id));
    },
    get: (id) => servers.get(String(id)) ?? null,
    health: (st, o) => health(st, o),
    status(st) {
      const c = st.cfg;
      return {
        instanceId: st.id, name: st.name, node: st.node, state: st.health.status, issues: st.health.issues ?? [], errors: st.errors,
        port: c?.port ?? null, bindAddress: c?.bindAddress ?? null, authMode: c?.authMode ?? null, allowedMethods: c?.allowedMethods ?? null,
        hostKey: st.hostKey ?? null,
        listening: listening(st.listen), listenCode: st.listen?.tcp?.code ?? st.bindError,
        mounts: (st.health.mounts ?? []), connections: st.stats.active(),
      };
    },
    accountNames: (st) => [...new Set([...(st.cfg?.accounts ?? []).map((a) => a.name), ...(st.cfg?.accountKeys ?? []).map((a) => a.name), ...(st.oloNames ?? [])])],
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
