// Orchestration : état en base, rendu, application sur la cible, santé par l'API Traefik, retour arrière.
import { createHash } from 'node:crypto';
import * as dockerTarget from './docker.js';
import * as nativeTarget from './native.js';
import { API_USER, renderDynamic, renderEnv, renderStatic, toYaml } from './render.js';
import { TraefikError, normConfig, normObject, publicObject } from './validate.js';

const CERT_WARN_DAYS = 14;
const CERT_EVERY_MS = 6 * 3600_000;
const hash = (s) => createHash('sha256').update(s).digest('hex');

export function createService(ctx, { targets = { docker: dockerTarget, native: nativeTarget }, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now } = {}) {
  const locks = new Map(); // une seule application à la fois par instance
  const serial = (id, fn) => {
    const next = (locks.get(id) ?? Promise.resolve()).catch(() => {}).then(fn);
    locks.set(id, next);
    return next;
  };
  const col = (id, name) => ctx.db.forInstance(id).collection(name);
  const objects = async (id) => col(id, 'objects').find({}).toArray();
  const stateOf = async (id) => (await col(id, 'state').findOne({})) ?? null;
  const setState = (id, patch) => col(id, 'state').updateOne({}, { $set: patch }, { upsert: true });

  async function api(cfg, path) {
    const host = cfg.apiHost || await targets[cfg.mode].address(ctx, cfg);
    if (!host) throw new TraefikError('NO_API_HOST');
    const h = host.includes(':') ? `[${host}]` : host;
    const res = await ctx.connectors.rest.request({ url: `http://${h}:${cfg.apiPort}${path}`, auth: { type: 'basic', username: API_USER, password: cfg.apiPassword }, timeoutMs: 5000, throwOnHttpError: false });
    if (!res.ok) throw new TraefikError(res.status === 401 ? 'API_AUTH' : 'API_ERROR');
    return res.body;
  }
  async function alive(cfg, tries = 6) {
    for (let i = 0; i < tries; i++) {
      try { await api(cfg, '/api/overview'); return true; } catch (e) { if (e.code === 'NO_API_HOST') return null; }
      await sleep(1500);
    }
    return false;
  }

  /** Remet la dernière configuration connue comme bonne (même cible) ; le service est recréé si la tentative l'avait recréé. */
  async function rollback(id, p, prev, recreated) {
    if (!prev?.installed || prev.target !== p.target || !prev.dynamic) return;
    const file = (name, content) => ({ name, content, mode: 0o600 });
    try {
      await targets[p.cfg.mode].apply(ctx, id, { ...p.cfg, version: prev.version ?? p.cfg.version, extraPorts: prev.extraPorts ?? [] },
        { static: file('traefik.yml', prev.static), dynamic: file('dynamic.yml', prev.dynamic) }, { recreate: recreated && !!prev.static });
    } catch { ctx.logger?.warn?.({ instanceId: id }, 'traefik: retour arrière échoué'); }
  }

  /** Certificats ACME présentés par Traefik, contrôlés toutes les 6 h ; alerte une fois sous le seuil. */
  async function checkCerts(inst, cfg, prev) {
    if (cfg.acme.challenge === 'none' || !prev.tlsHosts?.length || (prev.certCheckedAt && now() - new Date(prev.certCheckedAt).getTime() < CERT_EVERY_MS)) return;
    const address = cfg.apiHost || await targets[cfg.mode].address(ctx, cfg);
    if (!address) return;
    const certs = [];
    for (const host of prev.tlsHosts.slice(0, 50)) {
      try {
        const ip = await ctx.connectors.net.resolve(address);
        const c = await ctx.connectors.net.tlsCert(ip, cfg.httpsPort, { servername: host, timeoutMs: 3000 });
        const days = Math.floor((new Date(c.validTo).getTime() - now()) / 86_400_000);
        if (Number.isFinite(days)) certs.push({ host, days, validTo: new Date(c.validTo).toISOString() });
      } catch { /* adresse refusée par le connecteur ou service injoignable : la santé le signale par ailleurs */ }
    }
    const known = new Set((prev.certs ?? []).filter((c) => c.days < CERT_WARN_DAYS).map((c) => c.host));
    for (const c of certs) if (c.days < CERT_WARN_DAYS && !known.has(c.host)) ctx.events.emit('traefik.cert_expiring', { host: c.host, days: c.days }, { instanceId: inst.id, severity: 'warning' });
    await setState(inst.id, { certs, certCheckedAt: new Date(now()) });
  }

  async function plan(inst) {
    const cfg = normConfig(inst.config);
    const exposures = ctx.exposure ? await ctx.exposure.list() : [];
    const { config, published, skipped, ports, tlsHosts } = renderDynamic(cfg, await objects(inst.id), exposures);
    const dir = targets[cfg.mode].DIR;
    const files = { static: { name: 'traefik.yml', content: toYaml(renderStatic(cfg, dir, ports)), mode: 0o600 }, dynamic: { name: 'dynamic.yml', content: toYaml(config), mode: 0o600 } };
    // Tout ce qui impose de recréer le service : configuration statique, version, cible et jeton DNS.
    const staticHash = hash(JSON.stringify([cfg.mode, cfg.hostRef, cfg.version, files.static.content, renderEnv(cfg)]));
    return { cfg: { ...cfg, extraPorts: ports }, files, published, skipped, tlsHosts, staticHash, target: `${cfg.mode}:${cfg.hostRef}`, dynamicHash: hash(files.dynamic.content) };
  }

  /** Applique la configuration. `onlyIfChanged` : réconciliation silencieuse (job, événement d'exposition). */
  function apply(inst, { force = false, onlyIfChanged = false } = {}) {
    return serial(inst.id, async () => {
      const p = await plan(inst);
      const prev = await stateOf(inst.id);
      // La réconciliation (job, événement, opérateur, IA) n'installe jamais et ne change jamais de cible : action d'administrateur.
      if (onlyIfChanged && (!prev?.installed || prev.target !== p.target)) return { changed: false, installed: prev?.installed === true };
      const recreate = force || !prev?.installed || prev.staticHash !== p.staticHash;
      if (onlyIfChanged && !recreate && prev.dynamicHash === p.dynamicHash) return { changed: false, installed: true };
      try {
        await targets[p.cfg.mode].apply(ctx, inst.id, p.cfg, p.files, { recreate });
        if (await alive(p.cfg) === false) throw new TraefikError('API_UNREACHABLE');
      } catch (e) {
        await rollback(inst.id, p, prev, recreate);
        ctx.events.emit('traefik.apply_failed', { error: e.code ?? 'ERROR' }, { instanceId: inst.id, severity: 'warning' });
        throw e;
      }
      await setState(inst.id, { installed: true, target: p.target, staticHash: p.staticHash, dynamicHash: p.dynamicHash, dynamic: p.files.dynamic.content, static: p.files.static.content, version: p.cfg.version, extraPorts: p.cfg.extraPorts, tlsHosts: p.tlsHosts, certs: [], certCheckedAt: null, published: p.published, skipped: p.skipped, appliedAt: new Date() });
      ctx.events.emit('traefik.applied', { routes: p.published.length }, { instanceId: inst.id });
      return { changed: true, installed: true, published: p.published, skipped: p.skipped };
    });
  }

  return {
    apply,
    api,
    async status(inst) {
      const s = await stateOf(inst.id);
      return { installed: s?.installed === true, appliedAt: s?.appliedAt ?? null, published: s?.published ?? [], skipped: s?.skipped ?? [], health: s?.health ?? null, certs: s?.certs ?? [] };
    },
    /** Santé (job) : { status } du scheduler ; événement seulement aux transitions. */
    async health(inst) {
      const cfg = normConfig(inst.config);
      const prev = await stateOf(inst.id);
      if (!prev?.installed) return { status: 'ok' };
      let health;
      try {
        const o = await api(cfg, '/api/overview');
        const sum = (k) => (o?.http?.routers?.[k] ?? 0) + (o?.http?.services?.[k] ?? 0) + (o?.http?.middlewares?.[k] ?? 0);
        health = { status: sum('errors') ? 'degraded' : 'ok', routers: o?.http?.routers?.total ?? 0, services: o?.http?.services?.total ?? 0, errors: sum('errors'), warnings: sum('warnings') };
      } catch (e) { health = { status: 'down', error: e.code ?? 'ERROR' }; }
      if (health.status !== prev.health?.status && (prev.health || health.status !== 'ok')) {
        ctx.events.emit(health.status === 'ok' ? 'traefik.recovered' : 'traefik.unhealthy', { status: health.status }, { instanceId: inst.id, severity: health.status === 'ok' ? 'info' : 'warning' });
      }
      await setState(inst.id, { health: { ...health, at: new Date() } });
      if (health.status !== 'down') await checkCerts(inst, cfg, prev);
      return { status: health.status };
    },
    async uninstall(inst) {
      return serial(inst.id, async () => {
        const cfg = normConfig(inst.config);
        await targets[cfg.mode].uninstall(ctx, inst.id, cfg);
        await setState(inst.id, { installed: false, published: [], skipped: [], health: null });
        return { ok: true };
      });
    },
    async logs(inst, { tail = 200 } = {}) {
      const cfg = normConfig(inst.config);
      if ((await stateOf(inst.id))?.target !== `${cfg.mode}:${cfg.hostRef}`) throw new TraefikError('NOT_INSTALLED');
      return { lines: await targets[cfg.mode].logs(ctx, inst.id, cfg, { tail: Math.max(1, Math.min(Number(tail) || 200, 1000)) }) };
    },
    async listObjects(inst) { return (await objects(inst.id)).map(publicObject); },
    async saveObject(inst, kind, input) {
      const prev = await col(inst.id, 'objects').findOne({ kind, name: String(input?.name ?? '') });
      const o = normObject(kind, input, prev);
      await col(inst.id, 'objects').updateOne({ kind: o.kind, name: o.name }, { $set: o }, { upsert: true });
      return publicObject(o);
    },
    async deleteObject(inst, kind, name) {
      const all = await objects(inst.id);
      const used = all.some((o) => o.kind === 'router' && (kind === 'service' ? o.spec.service === name : kind === 'middleware' && o.spec.middlewares.includes(name)));
      if (used) throw new TraefikError('IN_USE');
      const r = await col(inst.id, 'objects').deleteOne({ kind: String(kind), name: String(name) });
      if (!r.deletedCount) throw new TraefikError('NOT_FOUND');
      return { ok: true };
    },
  };
}
