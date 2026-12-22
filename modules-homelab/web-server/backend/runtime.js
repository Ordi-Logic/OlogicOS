import { randomBytes, X509Certificate } from 'node:crypto';
import { readConfig, networkSignature } from './config.js';
import { createSiteHandler } from './site.js';
import { createStats, aggregate } from './stats.js';
import { createLockout, createRateLimiter, verifyPassword, sha256, verifyState } from './auth.js';
import { ssoAllowed } from './site.js';
import { SSO_CALLBACK_PATH } from './login-templates.js';
import { generateSelfSigned } from './selfsigned.js';
import { createDbAccess } from './db-access.js';
import { createApi } from './api.js';
import { renderTags } from './tags/index.js';

const MOD = 'web-server';
const SOURCE_TTL_MS = 60_000;
const HEALTH_EVERY_MS = 30_000;
const RANGES = { '1h': [3_600_000, 60_000], '24h': [86_400_000, 900_000], '7d': [7 * 86_400_000, 3_600_000], '30d': [30 * 86_400_000, 21_600_000] };
export const RANGE_KEYS = Object.keys(RANGES);

/**
 * État d'exécution des sites du module (un par instance) : liaison au service d'écoute du cœur, source de fichiers du nœud,
 * statistiques, journal d'accès, comptes. Le job `sync` (toutes les 10 s) rapproche l'état de la configuration et vide les statistiques.
 */
export function createRuntime() {
  const sites = new Map();
  let ctx = null;

  const db = (id) => ctx.db.forInstance(id);

  function make(id) {
    const st = {
      id, cfg: null, errors: [], node: null, name: '', sig: null, listen: null, bindError: null, certNotAfter: null,
      src: null, srcAt: 0, srcP: null, srcKey: '', health: { status: 'unknown', source: null, tlsDays: null }, lastHealthAt: 0, flags: new Set(),
      stats: createStats({ salt: randomBytes(8).toString('hex') }), lockout: createLockout(), limiter: createRateLimiter(),
      okCache: new Map(), activeCache: new Map(), tokenCache: new Map(), linkSecret: null, logBuf: 0, handler: null,
      access: createDbAccess({ ctx }), dbSig: '',
    };
    const emitInfo = (type, payload) => { try { ctx.events.emit(`${MOD}.${type}`, { instanceId: id, ...payload }, { instanceId: id, severity: 'info' }); } catch { /* jamais fatal */ } };
    st.handler = createSiteHandler({
      instanceId: id, api: createApi({ access: st.access, limiter: createRateLimiter(), emit: emitInfo }),
      render: (html, rc) => renderTags(html, { ...rc, dbs: st.cfg.dataDbs, access: st.access, onError: () => { st.dataErrors = (st.dataErrors ?? 0) + 1; } }, { maxTags: st.cfg.tplMaxTags }),
      sso: ctx.sso ? { redeem: (a) => ctx.sso.redeem(a) } : null,
      cfg: () => st.cfg, stats: st.stats, lockout: st.lockout, limiter: st.limiter,
      source: () => source(st), dropSource: () => dropSource(st),
      log: (e) => { try { db(id).collection('access').insertOne({ ...e, node: st.node ?? 'master' }).catch(() => {}); } catch { /* journal indisponible : jamais fatal pour une requête */ } },
      auth: {
        basic: (user, pw) => verifyBasic(st, user, pw), token: (hash) => verifyToken(st, hash),
        linkSecret: () => linkSecret(st), active: (user) => userActive(st, user),
      },
    });
    return st;
  }

  // --- source de fichiers du nœud --------------------------------------------------------------------------------
  async function source(st) {
    const now = Date.now();
    if (st.src && now - st.srcAt < SOURCE_TTL_MS) return st.src;
    if (!st.srcP) {
      if (!ctx.storage?.open) throw Object.assign(new Error('UNAVAILABLE'), { code: 'UNAVAILABLE' });
      st.srcP = ctx.storage.open({ serve: true, node: st.node }, st.cfg.source).then((h) => {
        const old = st.src; st.src = h; st.srcAt = Date.now();
        if (old) setTimeout(() => old.close?.().catch?.(() => {}), 30_000).unref?.();
        return h;
      }).finally(() => { st.srcP = null; });
    }
    return st.srcP;
  }
  function dropSource(st) {
    const old = st.src; st.src = null; st.srcAt = 0;
    if (old) setTimeout(() => old.close?.().catch?.(() => {}), 5_000).unref?.();
  }

  // --- comptes, jetons, secret de liens signés -------------------------------------------------------------------
  async function verifyBasic(st, user, password) {
    const name = String(user).toLowerCase();
    const ck = sha256(`${name}\u0000${password}`);
    const hit = st.okCache.get(ck);
    if (hit && hit.exp > Date.now()) return hit.name;
    const rec = await db(st.id).collection('users').findOne({ name });
    const ok = rec && rec.enabled !== false ? await verifyPassword(password, rec) : (await verifyPassword(password, null), false);
    if (!ok) return null;
    if (st.okCache.size > 1000) st.okCache.clear();
    st.okCache.set(ck, { name: rec.name, exp: Date.now() + 60_000 });
    return rec.name;
  }
  /** Un compte supprimé ou désactivé perd sa session (vérifié au plus toutes les 30 s par compte). */
  async function userActive(st, user) {
    const hit = st.activeCache.get(user);
    if (hit && hit.exp > Date.now()) return hit.ok;
    let ok;
    if (String(user).startsWith('portal:')) { // compte du portail : toujours actif ET toujours admis par la liste du site
      let who = null; try { who = ctx.sso ? await ctx.sso.resolve(String(user).slice(7)) : null; } catch { who = null; }
      ok = st.cfg?.authSso === true && ssoAllowed(st.cfg, who);
    } else {
      const rec = await db(st.id).collection('users').findOne({ name: String(user).toLowerCase() });
      ok = !!rec && rec.enabled !== false;
    }
    if (st.activeCache.size > 1000) st.activeCache.clear();
    st.activeCache.set(user, { ok, exp: Date.now() + 30_000 });
    return ok;
  }
  async function verifyToken(st, hash) {
    const hit = st.tokenCache.get(hash);
    if (hit && hit.exp > Date.now()) return hit.name;
    const rec = await db(st.id).collection('tokens').findOne({ hash });
    if (!rec || (rec.expiresAt && new Date(rec.expiresAt) <= new Date())) return null;
    if (st.tokenCache.size > 1000) st.tokenCache.clear();
    st.tokenCache.set(hash, { name: rec.name, exp: Date.now() + 30_000 });
    return rec.name;
  }
  async function linkSecret(st) {
    if (st.linkSecret) return st.linkSecret;
    const col = db(st.id).collection('state');
    const doc = await col.findOne({ key: 'linkSecret' });
    if (doc?.payload) { try { st.linkSecret = ctx.crypto.decrypt(doc.payload, `link:${st.id}`); } catch { st.linkSecret = null; } }
    if (!st.linkSecret) {
      st.linkSecret = randomBytes(32).toString('base64url');
      try { await col.updateOne({ key: 'linkSecret' }, { $set: { payload: ctx.crypto.encrypt(st.linkSecret, `link:${st.id}`) } }, { upsert: true }); } catch { /* satellite : secret volatil, les liens émis expirent au redémarrage */ }
    }
    return st.linkSecret;
  }

  /** Fournisseur de l'identification par le portail : l'URL de retour vient de l'état signé par CE site (jamais d'une valeur libre). */
  async function ssoCallback(instanceId, state) {
    const st = sites.get(String(instanceId));
    if (!st?.cfg?.authSso) return null;
    const o = verifyState(await linkSecret(st), state);
    return o && o.i === st.id ? { url: `${o.o}${SSO_CALLBACK_PATH}` } : null;
  }

  // --- certificat auto-signé -------------------------------------------------------------------------------------
  async function loadSelfSigned(st, { regenerate = false } = {}) {
    const col = db(st.id).collection('certs');
    const mem = sites.get(st.id)?.volatileCert;
    if (mem && !regenerate) return mem;
    if (regenerate && sites.get(st.id)) sites.get(st.id).volatileCert = null;
    const doc = regenerate ? null : await col.findOne({ key: 'selfsigned' });
    if (doc?.payload) {
      try { return { ...JSON.parse(ctx.crypto.decrypt(doc.payload, `cert:${st.id}`)), stamp: String(doc.createdAt?.getTime?.() ?? 0) }; } catch { /* régénéré */ }
    }
    const gen = await generateSelfSigned({ hosts: st.cfg.hosts });
    const createdAt = new Date();
    try {
      await col.updateOne({ key: 'selfsigned' }, { $set: { payload: ctx.crypto.encrypt(JSON.stringify({ certificatePem: gen.certificatePem, privateKeyPem: gen.privateKeyPem }), `cert:${st.id}`), notAfter: gen.notAfter, createdAt } }, { upsert: true });
    } catch {
      // Satellite : pas de clé maîtresse locale (aucun secret au repos). Le certificat reste en mémoire et est régénéré au redémarrage.
      const real = sites.get(st.id); if (real) real.volatileCert = { certificatePem: gen.certificatePem, privateKeyPem: gen.privateKeyPem, stamp: String(createdAt.getTime()) };
    }
    return { certificatePem: gen.certificatePem, privateKeyPem: gen.privateKeyPem, stamp: String(createdAt.getTime()) };
  }

  // --- application de la configuration ---------------------------------------------------------------------------
  async function apply(instance, { regenerateCert = false } = {}) {
    const id = String(instance.id);
    const st = sites.get(id) ?? make(id);
    sites.set(id, st);
    const { cfg, errors } = readConfig(instance.config);
    st.name = instance.name; st.node = instance.satelliteId ? String(instance.satelliteId) : null;
    const key = `${st.node ?? ''}|${cfg.source}`;
    if (st.srcKey !== key) { dropSource(st); st.srcKey = key; }
    let certStamp = '';
    if (cfg.httpsPort && cfg.tlsSource === 'selfsigned' && !errors.length) {
      const c = await loadSelfSigned({ ...st, cfg }, { regenerate: regenerateCert });
      cfg.certificatePem = c.certificatePem; cfg.privateKeyPem = c.privateKeyPem; certStamp = c.stamp;
    } else if (cfg.httpsPort && cfg.tlsSource === 'selfsigned') errors.push('CERT_PENDING'); // config invalide par ailleurs : pas de génération
    if (cfg.authSso && !ctx.sso) errors.push('SSO_UNAVAILABLE'); // satellite : le service d'identité du portail n'y est pas disponible
    const usesDb = (cfg.tplEnabled && cfg.dataDbs.length > 0) || cfg.apiEnabled;
    if (usesDb && !ctx.databases) errors.push('DB_UNAVAILABLE'); // satellite : `ctx.databases` n'y existe que si le pont du maître est actif (bases référencées par les instances de CE satellite)
    const dbSig = JSON.stringify([instance.config?.dataDatabases, instance.config?.apiDatabase]);
    if (dbSig !== st.dbSig) { st.access.forget(); st.dbSig = dbSig; }
    const fatal = errors.filter((e) => e !== 'CERT_PENDING');
    st.cfg = cfg; st.errors = [...new Set([...errors.filter((e) => e !== 'CERT_MISSING' || cfg.tlsSource === 'vault')])];
    if (fatal.length) { await ctx.listeners.unbind(id).catch(() => {}); st.sig = null; st.listen = null; st.bindError = 'INVALID_CONFIG'; return st; }
    const sig = networkSignature(cfg, certStamp);
    const before = [st.bindError, st.sig, listening(st.listen)].join('|');
    try {
      if (sig !== st.sig) {
        st.listen = await ctx.listeners.bind(id, {
          hosts: cfg.hosts, isDefault: cfg.isDefault, bindAddress: cfg.bindAddress, trustedProxies: cfg.trustedProxies, handler: st.handler,
          http: cfg.httpPort ? { port: cfg.httpPort } : undefined,
          https: cfg.httpsPort ? { port: cfg.httpsPort, certificate: { certificatePem: cfg.certificatePem, privateKeyPem: cfg.privateKeyPem, passphrase: cfg.passphrase } } : undefined,
        });
        st.sig = sig; st.bindError = null;
      } else if (!listening(st.listen)) st.listen = await ctx.listeners.retry(id); // port occupé puis libéré, etc.
      st.certNotAfter = st.listen?.certNotAfter ?? null;
    } catch (e) { st.sig = null; st.listen = null; st.bindError = typeof e?.code === 'string' ? e.code : 'BIND_FAILED'; }
    if (before !== [st.bindError, st.sig, listening(st.listen)].join('|')) st.lastHealthAt = 0; // état d'écoute changé : santé recalculée tout de suite
    return st;
  }
  const listening = (l) => !!l && (!l.http || l.http.listening) && (!l.https || l.https.listening);

  // --- santé ------------------------------------------------------------------------------------------------------
  async function health(st, { force = false } = {}) {
    const now = Date.now();
    if (!force && now - st.lastHealthAt < HEALTH_EVERY_MS) return st.health;
    st.lastHealthAt = now;
    let status = 'ok'; const issues = [];
    if (st.bindError) { status = 'down'; issues.push(st.bindError); }
    else if (st.listen) for (const p of ['http', 'https']) if (st.listen[p] && !st.listen[p].listening) { status = 'down'; issues.push(st.listen[p].code ?? 'BIND_FAILED'); }
    let source = 'ok';
    if (!st.errors.length) {
      try { const h = await source_(st); await h.stat(st.cfg.rootPath); } catch (e) { source = e?.code === 'NOT_FOUND' || e?.code === 'NOT_CONFIGURED' ? 'NOT_FOUND' : (['UNSUPPORTED', 'UNAVAILABLE', 'AUTH'].includes(e?.code) ? e.code : 'UNREACHABLE'); dropSource(st); if (status === 'ok') status = 'degraded'; issues.push(`SOURCE_${source}`); }
    } else { status = 'down'; issues.push(...st.errors); }
    if (!st.errors.length && ctx.databases) {
      const dbs = [...(st.cfg.tplEnabled ? st.cfg.dataDbs : []), ...(st.cfg.apiEnabled && st.cfg.apiDb ? [st.cfg.apiDb] : [])];
      const seen = new Set();
      for (const d of dbs) { if (seen.has(d.dbInstanceId)) continue; seen.add(d.dbInstanceId); if (!(await st.access.ping(d))) { if (status === 'ok') status = 'degraded'; issues.push('DATA_DB_DOWN'); break; } }
    }
    let tlsDays = null;
    if (st.certNotAfter) {
      tlsDays = Math.floor((Date.parse(st.certNotAfter) - now) / 86_400_000);
      const warn = Number(await ctx.getInstanceAlertThreshold(st.id, `${MOD}.cert_expiring`)) || 14;
      if (tlsDays < 0) { status = status === 'down' ? status : 'degraded'; issues.push('CERT_EXPIRED'); } else if (tlsDays <= warn) { if (status === 'ok') status = 'degraded'; issues.push('CERT_EXPIRING'); }
    }
    st.health = { status, source, tlsDays, issues };
    return st.health;
  }
  const source_ = (st) => source(st);

  // --- événements aux transitions ---------------------------------------------------------------------------------
  function transitions(st, h) {
    const emit = (type, payload = {}, severity) => ctx.events.emit(`${MOD}.${type}`, { instanceId: st.id, ...payload }, { instanceId: st.id, severity });
    const flag = (name, on, up, down, payload) => {
      if (on && !st.flags.has(name)) { st.flags.add(name); emit(up, payload, 'warning'); } else if (!on && st.flags.has(name)) { st.flags.delete(name); if (down) emit(down, payload, 'info'); }
    };
    const bind = h.issues?.find((i) => ['PORT_IN_USE', 'PORT_DENIED', 'BIND_FAILED', 'HOST_CONFLICT', 'DEFAULT_CONFLICT', 'PORT_PROTOCOL_MISMATCH', 'ADDRESS_MISMATCH'].includes(i));
    flag('bind', !!bind, 'bind_failed', 'bind_recovered', { code: bind });
    flag('down', h.status === 'down' && !bind, 'site_down', 'site_recovered', { issues: h.issues });
    flag('source', h.issues?.some((i) => i.startsWith('SOURCE_')), 'source_unreachable', 'source_recovered', { code: h.source });
    flag('certExpired', h.issues?.includes('CERT_EXPIRED'), 'cert_expired', null, { days: h.tlsDays });
    flag('certExpiring', h.issues?.includes('CERT_EXPIRING'), 'cert_expiring', null, { days: h.tlsDays });
    // Un seul rétablissement « cert_restored » quand le certificat n'est plus ni expiré ni proche de l'expiration.
    if ((st.flags.has('certWas')) && !st.flags.has('certExpired') && !st.flags.has('certExpiring')) { st.flags.delete('certWas'); emit('cert_restored', { days: h.tlsDays }, 'info'); }
    if (st.flags.has('certExpired') || st.flags.has('certExpiring')) st.flags.add('certWas');
  }

  async function flush(st, { all = false } = {}) {
    for (const doc of st.stats.drain({ all })) await db(st.id).collection('stats').insertOne({ ...doc, node: st.node ?? 'master' }).catch(() => {});
  }

  async function checkRates(st) {
    const cur = st.stats.current();
    if (cur.req >= 20) {
      const pct = Math.round(((cur.classes[5] ?? 0) / cur.req) * 100);
      const th = Number(await ctx.getInstanceAlertThreshold(st.id, `${MOD}.error_rate_high`)) || 20;
      const on = pct >= th;
      if (on && !st.flags.has('rate')) { st.flags.add('rate'); ctx.events.emit(`${MOD}.error_rate_high`, { instanceId: st.id, pct, requests: cur.req }, { instanceId: st.id, severity: 'warning' }); } else if (!on && st.flags.has('rate')) { st.flags.delete('rate'); ctx.events.emit(`${MOD}.error_rate_recovered`, { instanceId: st.id, pct }, { instanceId: st.id, severity: 'info' }); }
    }
    const th2 = Number(await ctx.getInstanceAlertThreshold(st.id, `${MOD}.auth_failures`)) || 20;
    const on2 = cur.authFail >= th2;
    if (on2 && !st.flags.has('authf')) { st.flags.add('authf'); ctx.events.emit(`${MOD}.auth_failures`, { instanceId: st.id, count: cur.authFail }, { instanceId: st.id, severity: 'warning' }); } else if (!on2) st.flags.delete('authf');
  }

  return {
    init(c) { ctx = c; ctx.sso?.register({ callback: ssoCallback }); },
    sites,
    apply,
    /** Job : applique la configuration, vide les statistiques, évalue la santé et émet les transitions. */
    async sync(instance) {
      const st = await apply(instance);
      const h = await health(st);
      transitions(st, h);
      await flush(st);
      await checkRates(st);
      const live = st.stats.current();
      if (live.req) ctx.events.emit(`${MOD}.stats`, { instanceId: st.id, req: live.req, bytes: live.bytes, errors5xx: live.classes[5] ?? 0 }, { instanceId: st.id, severity: 'info' });
      return { status: h.status === 'unknown' ? 'ok' : h.status };
    },
    async release(id, { forget = false } = {}) {
      const st = sites.get(String(id));
      await ctx.listeners.unbind(String(id)).catch(() => {});
      if (st) { await flush(st, { all: true }); dropSource(st); st.sig = null; st.listen = null; if (forget) sites.delete(String(id)); }
    },
    linkSecret: (st) => linkSecret(st),
    async regenerateCert(instance) { const st = await apply(instance, { regenerateCert: true }); await health(st, { force: true }); return st; },
    get: (id) => sites.get(String(id)) ?? null,
    health: async (st, o) => health(st, o),
    status(st) {
      const c = st.cfg;
      return {
        instanceId: st.id, name: st.name, node: st.node, state: st.health.status, issues: st.health.issues ?? [], errors: st.errors,
        hosts: c?.hosts ?? [], isDefault: !!c?.isDefault, source: c?.source ?? '', auth: c ? { basic: c.authBasic, token: c.authToken, sso: c.authSso === true } : null,
        // Résumé sans secret des fonctions « données » : aucun identifiant de base, seulement alias, tables et points d'accès déclarés.
        data: c ? { enabled: !!c.tplEnabled, sources: (c.dataDbs ?? []).map((d) => ({ alias: d.alias, tables: d.tables.length })) } : null,
        api: c ? { enabled: !!c.apiEnabled, prefix: c.apiPrefix, docs: !!c.apiDocs, tables: c.apiDb?.tables?.length ?? 0, rateLimitPerMin: c.apiRateLimitPerMin, endpoints: (c.apiEndpoints ?? []).map((e) => ({ method: e.method, path: e.path, op: e.op, table: e.table })) } : null,
        http: st.listen?.http ?? null, https: st.listen?.https ?? null, certNotAfter: st.certNotAfter, tlsDays: st.health.tlsDays ?? null,
        connections: st.stats.activeConnections(), live: st.stats.current() && { req: st.stats.current().req, bytes: st.stats.current().bytes },
      };
    },
    async stats(id, { range = '24h', admin = false } = {}) {
      const [span, step] = RANGES[range] ?? RANGES['24h'];
      const since = new Date(Date.now() - span);
      const docs = await db(String(id)).collection('stats').find({ ts: { $gte: since } }).sort({ ts: 1 }).toArray();
      const st = sites.get(String(id));
      if (st) { docs.push(...st.stats.pending()); const cur = st.stats.current(); if (cur.req) docs.push(cur); }
      return { range, stepMs: step, ...aggregate(docs, { stepMs: step, withIps: admin }) };
    },
    async logs(id, { limit = 100, status, ip, pathContains, since } = {}) {
      const f = {};
      if (Number.isInteger(status)) f.status = status;
      if (typeof ip === 'string' && ip) f.ip = ip.slice(0, 64);
      if (typeof pathContains === 'string' && pathContains) f.path = { $regex: pathContains.slice(0, 100).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') };
      if (since) f.ts = { $gte: new Date(since) };
      return db(String(id)).collection('access').find(f).sort({ ts: -1 }).limit(Math.min(Math.max(limit, 1), 500)).toArray();
    },
    certInfo(pem) { try { const x = new X509Certificate(pem); return { subject: x.subject, notAfter: new Date(x.validTo).toISOString() }; } catch { return null; } },
  };
}
