import { Readable } from 'node:stream';
import os from 'node:os';
import { readConfig, networkSignature, policySignature, ipMatcher, serverAddressOf } from './config.js';
import { createStats, aggregate } from './stats.js';
import { handleRequest } from './tftp/engine.js';
import { templateById, catalog, deployTemplate } from './templates/index.js';
import { dhcpHints } from './dhcp.js';

const MOD = 'tftp-server';
const SOURCE_TTL_MS = 60_000;
const HEALTH_EVERY_MS = 30_000;
const RANGES = { '1h': [3_600_000, 60_000], '24h': [86_400_000, 900_000], '7d': [7 * 86_400_000, 3_600_000], '30d': [30 * 86_400_000, 21_600_000] };
export const RANGE_KEYS = Object.keys(RANGES);
const BIND_CODES = ['PORT_IN_USE', 'PORT_DENIED', 'BIND_FAILED', 'PORT_TAKEN', 'PORT_PROTOCOL_MISMATCH', 'INVALID_PORT', 'INVALID_ADDRESS'];
const stripV6 = (ip) => String(ip ?? '').replace(/^::ffff:/i, '');

/**
 * État d'exécution des serveurs TFTP du module (un par instance) : écoute UDP du cœur (`ctx.listeners.bindUdp`), source de fichiers du nœud
 * (`ctx.storage.open({ share: true, node })`), statistiques, journal des transferts. Le job `sync` (10 s) rapproche l'état de la configuration.
 */
export function createRuntime() {
  const servers = new Map();
  let ctx = null;
  const db = (id) => ctx.db.forInstance(id);

  function make(id) {
    return {
      id, cfg: null, errors: [], node: null, name: '', sig: null, polSig: null, listen: null, bound: false, bindError: null,
      src: { h: null, at: 0, p: null }, health: { status: 'unknown', issues: [] }, lastHealthAt: 0, flags: new Set(),
      stats: createStats(), perIp: new Map(), allow: null, deny: null,
    };
  }

  // --- source de fichiers du nœud ------------------------------------------------------------------------------
  async function source(st) {
    const e = st.src;
    if (e.h && Date.now() - e.at < SOURCE_TTL_MS) return e.h;
    if (e.p) return e.p;
    if (!ctx.storage?.open) throw Object.assign(new Error('UNAVAILABLE'), { code: 'UNAVAILABLE' });
    e.p = ctx.storage.open({ share: true, node: st.node }, st.cfg.source).then((h) => {
      const old = e.h; e.h = h; e.at = Date.now();
      if (old) setTimeout(() => old.close?.().catch?.(() => {}), 30_000).unref?.();
      return h;
    }).finally(() => { e.p = null; });
    return e.p;
  }
  function dropSource(st) {
    if (st.src.h) { const h = st.src.h; setTimeout(() => h.close?.().catch?.(() => {}), 5_000).unref?.(); }
    st.src = { h: null, at: 0, p: null };
  }

  // --- requêtes ------------------------------------------------------------------------------------------------------
  const admitted = (st, ip) => {
    if (st.deny?.any && st.deny.test(ip)) return false;
    if (st.allow?.any && !st.allow.test(ip)) return false;
    return true;
  };
  function envOf(st) {
    const c = st.cfg;
    return {
      cfg: c, stats: st.stats, tmpDir: os.tmpdir(),
      acquire(ip) {
        if (st.stats.active() >= c.maxSessions) return null;
        if (c.maxPerIp > 0 && (st.perIp.get(ip) ?? 0) >= c.maxPerIp) return null;
        st.perIp.set(ip, (st.perIp.get(ip) ?? 0) + 1);
        let done = false;
        return () => { if (done) return; done = true; const n = (st.perIp.get(ip) ?? 1) - 1; if (n <= 0) st.perIp.delete(ip); else st.perIp.set(ip, n); };
      },
      fs: {
        stat: async (rel) => (await source(st)).stat(rel),
        read: async (rel) => (await source(st)).read(rel),
        write: async (rel, stream, o) => (await source(st)).write(rel, stream, { overwrite: false, size: o?.size ?? null }),
        canWrite: async () => { try { return (await source(st)).access === 'write'; } catch { return false; } },
      },
      // Journal des transferts (TTL 14 j) : jamais de contenu ; le nom de fichier demandé est tronqué et nettoyé par le moteur.
      record: (entry) => { db(st.id).collection('access').insertOne({ ...entry, node: st.node ?? 'master' }).catch(() => {}); },
    };
  }
  function onDatagram(st, msg, rinfo, udp) {
    if (!st.cfg || st.errors.length) return;
    const ip = stripV6(udp.clientIp);
    if (!admitted(st, ip)) { st.stats.denied(); return; } // refus silencieux : ne confirme pas la présence du service
    return handleRequest(msg, rinfo, { ...udp, clientIp: ip }, envOf(st));
  }

  // --- écoute -----------------------------------------------------------------------------------------------------------
  const listening = (l) => !!l?.udp?.listening;
  async function bind(st, cfg) {
    try {
      if (!st.bound) {
        st.listen = await ctx.listeners.bindUdp(st.id, { port: cfg.port, bindAddress: cfg.bindAddress, handler: (msg, rinfo, udp) => onDatagram(st, msg, rinfo, udp) });
        st.bound = true; st.bindError = null;
      } else if (!listening(st.listen)) st.listen = await ctx.listeners.retry(st.id);
      else st.bindError = null;
    } catch (e) { st.listen = null; st.bound = false; st.bindError = typeof e?.code === 'string' ? e.code : 'BIND_FAILED'; }
  }
  async function unbind(st) {
    if (st.bound) await ctx.listeners.unbindUdp(st.id).catch(() => {});
    st.bound = false; st.listen = null;
  }

  // --- application de la configuration ---------------------------------------------------------------------------
  async function apply(instance) {
    const id = String(instance.id);
    const st = servers.get(id) ?? make(id);
    servers.set(id, st);
    const { cfg, errors } = readConfig(instance.config);
    st.name = instance.name; st.node = instance.satelliteId ? String(instance.satelliteId) : null;
    const pol = policySignature(cfg);
    if (st.polSig !== pol) dropSource(st);
    st.polSig = pol;
    st.allow = ipMatcher(cfg.ipAllow); st.deny = ipMatcher(cfg.ipDeny);
    st.cfg = cfg; st.errors = [...new Set(errors)];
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
    let status = 'ok'; const issues = []; let sourceState = 'ok'; let sourceAccess = null;
    if (st.errors.length) { status = 'down'; issues.push(...st.errors); }
    else if (st.bindError) { status = 'down'; issues.push(st.bindError); }
    else if (st.listen?.udp && !st.listen.udp.listening) { status = 'down'; issues.push(st.listen.udp.code ?? 'BIND_FAILED'); }
    if (!st.errors.length) {
      try { const h = await source(st); sourceAccess = h.access ?? 'read'; await h.stat(st.cfg.rootPath); } catch (e) {
        sourceState = e?.code === 'NOT_FOUND' || e?.code === 'NOT_CONFIGURED' ? 'NOT_FOUND' : (['UNSUPPORTED', 'UNAVAILABLE', 'AUTH'].includes(e?.code) ? e.code : 'UNREACHABLE');
        dropSource(st);
        if (status === 'ok') status = 'degraded';
        issues.push(`SOURCE_${sourceState}`);
      }
      if (sourceState === 'ok' && !st.cfg.readOnly && sourceAccess !== 'write') { if (status === 'ok') status = 'degraded'; issues.push('SOURCE_READ_ONLY'); }
    }
    st.health = { status, issues: [...new Set(issues)], source: { state: sourceState, access: sourceAccess } };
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
    flag('source', h.issues.some((i) => i.startsWith('SOURCE_') && i !== 'SOURCE_READ_ONLY'), 'source_unreachable', 'source_recovered', { issues: h.issues.filter((i) => i.startsWith('SOURCE_')) });
  }

  async function flush(st, { all = false } = {}) {
    for (const doc of st.stats.drain({ all })) await db(st.id).collection('stats').insertOne({ ...doc, node: st.node ?? 'master' }).catch(() => {});
  }

  async function checkErrors(st) {
    const cur = st.stats.current();
    const th = Number(await ctx.getInstanceAlertThreshold(st.id, `${MOD}.transfer_errors`)) || 20;
    if (cur.errors >= th && !st.flags.has('errs')) { st.flags.add('errs'); ctx.events.emit(`${MOD}.transfer_errors`, { instanceId: st.id, count: cur.errors }, { instanceId: st.id, severity: 'warning' }); } else if (cur.errors < th) st.flags.delete('errs');
  }

  // --- aide DHCP, modèles ---------------------------------------------------------------------------------------
  const serverIp = (st, override) => override || serverAddressOf(st.cfg, String(process.env.OLOGICOS_PUBLIC_HOST ?? '').trim()) || null;

  async function deploy(st, templateId, { overwrite = false, expected = {}, serverIpOverride } = {}) {
    const t = templateById(templateId);
    if (!t) throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
    if (st.errors.length) throw Object.assign(new Error('INVALID_CONFIG'), { code: 'INVALID_CONFIG' });
    const h = await source(st);
    if (h.access !== 'write') throw Object.assign(new Error('SOURCE_READ_ONLY'), { code: 'SOURCE_READ_ONLY' });
    const io = {
      exists: async (rel) => { try { await h.stat(rel); return true; } catch (e) { if (e?.code === 'NOT_FOUND') return false; throw e; } },
      mkdirp: async (rel) => {
        let cur = '';
        for (const seg of rel.split('/')) {
          cur = cur ? `${cur}/${seg}` : seg;
          try { await h.stat(cur); } catch (e) { if (e?.code !== 'NOT_FOUND') throw e; try { await h.mkdir(cur); } catch (e2) { if (e2?.code !== 'EXISTS') throw e2; } }
        }
      },
      put: (rel, buf, ow) => h.write(rel, Readable.from([buf]), { overwrite: ow, size: buf.length }),
    };
    if (st.cfg.rootPath) await io.mkdirp(st.cfg.rootPath);
    const vars = { serverIp: serverIp(st, serverIpOverride), httpBase: st.cfg.httpBaseUrl };
    const r = await deployTemplate(t, { rest: ctx.connectors.rest, io, vars, overwrite, expected, rootPrefix: st.cfg.rootPath });
    ctx.events.emit(`${MOD}.operation`, { action: 'deploy', template: t.id, instanceId: st.id, written: r.files.filter((f) => f.status === 'written').length }, { instanceId: st.id, persist: true });
    return r;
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
      await checkErrors(st);
      const live = st.stats.current();
      if (live.transfers) ctx.events.emit(`${MOD}.stats`, { instanceId: st.id, transfers: live.transfers, readBytes: live.readBytes, writeBytes: live.writeBytes }, { instanceId: st.id, severity: 'info' });
      return { status: h.status === 'unknown' ? 'ok' : h.status };
    },
    async release(id, { forget = false } = {}) {
      const st = servers.get(String(id));
      if (!st) return;
      await unbind(st);
      await flush(st, { all: true }); dropSource(st); st.sig = null;
      if (forget) servers.delete(String(id));
    },
    get: (id) => servers.get(String(id)) ?? null,
    health: (st, o) => health(st, o),
    deploy,
    catalog,
    dhcp(st, { templateId, serverIp: override } = {}) {
      return dhcpHints({ serverIp: serverIp(st, override), templateId: templateId ?? 'ipxe', httpBase: st.cfg?.httpBaseUrl ?? '', port: st.cfg?.port ?? 69 });
    },
    status(st) {
      const c = st.cfg;
      return {
        instanceId: st.id, name: st.name, node: st.node, state: st.health.status, issues: st.health.issues ?? [], errors: st.errors,
        port: c?.port ?? null, bindAddress: c?.bindAddress ?? null, source: c?.source ?? null, rootPath: c?.rootPath ?? '', readOnly: c?.readOnly ?? true,
        serverIp: c ? serverIp(st) : null, sourceState: st.health.source?.state ?? 'unknown', sourceAccess: st.health.source?.access ?? null,
        listening: listening(st.listen), listenCode: st.listen?.udp?.code ?? st.bindError, transfers: st.stats.active(),
      };
    },
    async stats(id, { range = '24h' } = {}) {
      const [span, step] = RANGES[range] ?? RANGES['24h'];
      const docs = await db(String(id)).collection('stats').find({ ts: { $gte: new Date(Date.now() - span) } }).sort({ ts: 1 }).toArray();
      const st = servers.get(String(id));
      if (st) { docs.push(...st.stats.pending()); const cur = st.stats.current(); if (cur.transfers || cur.denied) docs.push(cur); }
      return { range, stepMs: step, ...aggregate(docs, { stepMs: step }) };
    },
    async logs(id, { limit = 100, ok } = {}) {
      const f = {};
      if (typeof ok === 'boolean') f.ok = ok;
      return db(String(id)).collection('access').find(f).sort({ ts: -1 }).limit(Math.min(Math.max(limit, 1), 500)).toArray();
    },
  };
}
