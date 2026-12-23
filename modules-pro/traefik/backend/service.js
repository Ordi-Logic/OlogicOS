// Orchestration : état en base, rendu, application sur la cible, santé par l'API Traefik, retour arrière.
import { createHash } from 'node:crypto';
import * as dockerTarget from './docker.js';
import * as externalTarget from './external.js';
import * as nativeTarget from './native.js';
import { API_USER, renderDynamic, renderEnv, renderStatic, toYaml, witnessName } from './render.js';
import { TraefikError, isHost, normConfig, normObject, publicObject } from './validate.js';

const CERT_WARN_DAYS = 14;
const CERT_EVERY_MS = 6 * 3600_000;
const hash = (s) => createHash('sha256').update(s).digest('hex');

export function createService(ctx, { targets = { docker: dockerTarget, native: nativeTarget, external: externalTarget }, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now } = {}) {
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
    let url; let auth; let insecure;
    if (cfg.mode === 'external') {
      url = `${cfg.apiUrl}${path}`;
      auth = cfg.apiUser ? { type: 'basic', username: cfg.apiUser, password: cfg.apiPassword } : undefined;
      insecure = cfg.insecureApi;
    } else {
      const host = cfg.apiHost || await targets[cfg.mode].address(ctx, cfg);
      if (!host) throw new TraefikError('NO_API_HOST');
      url = `http://${host.includes(':') ? `[${host}]` : host}:${cfg.apiPort}${path}`;
      auth = { type: 'basic', username: API_USER, password: cfg.apiPassword };
    }
    const res = await ctx.connectors.rest.request({ url, ...(auth ? { auth } : {}), ...(insecure ? { insecure } : {}), timeoutMs: 5000, throwOnHttpError: false });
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

  /** Traefik existant : le fichier déposé est-il bien lu (dossier du « file provider ») ? */
  async function watched(cfg, tries = 6) {
    for (let i = 0; i < tries; i++) {
      try { await api(cfg, `/api/http/middlewares/${witnessName(cfg.instanceId)}@file`); return true; } catch { await sleep(1500); }
    }
    return false;
  }
  const locationOf = (cfg) => (cfg.mode === 'external' ? { publishVia: cfg.publishVia, hostRef: cfg.hostRef, containerName: cfg.containerName, dynamicDir: cfg.dynamicDir } : null);
  async function unpublish(id, location) {
    try { await targets.external.uninstall(ctx, id, location); } catch { ctx.logger?.warn?.({ instanceId: id }, 'traefik: retrait de la publication échoué'); }
  }

  /** Remet la dernière configuration connue comme bonne (même cible) ; le service est recréé si la tentative l'avait recréé. */
  async function rollback(id, p, prev, recreated) {
    const external = p.cfg.mode === 'external';
    if (!prev?.installed || prev.target !== p.target || !prev.dynamic) {
      if (external) await unpublish(id, p.location);
      return;
    }
    const file = (name, content) => ({ name, content, mode: 0o600 });
    try {
      await targets[p.cfg.mode].apply(ctx, id, { ...p.cfg, version: prev.version ?? p.cfg.version, extraPorts: prev.extraPorts ?? [] },
        { static: file('traefik.yml', prev.static), dynamic: file('dynamic.yml', prev.dynamic) }, { recreate: recreated && !!prev.static });
    } catch { ctx.logger?.warn?.({ instanceId: id }, 'traefik: retour arrière échoué'); }
  }

  const list = async (cfg, path) => { const r = await api(cfg, `${path}?per_page=1000`); return Array.isArray(r) ? r : []; };
  /** Noms servis en TLS par un Traefik existant, lus dans les règles `Host()` de ses routeurs. */
  async function liveTlsHosts(cfg) {
    try {
      const routers = await list(cfg, '/api/http/routers');
      return [...new Set(routers.filter((r) => r.tls).flatMap((r) => [...String(r.rule).matchAll(/Host\(`([^`]+)`\)/g)].map((m) => m[1].toLowerCase())).filter(isHost))];
    } catch { return []; }
  }

  /** Certificats ACME présentés par Traefik, contrôlés toutes les 6 h ; alerte une fois sous le seuil. */
  async function checkCerts(inst, cfg, prev) {
    const external = cfg.mode === 'external';
    if (prev.certCheckedAt && now() - new Date(prev.certCheckedAt).getTime() < CERT_EVERY_MS) return;
    if (!external && (cfg.acme.challenge === 'none' || !prev.tlsHosts?.length)) return;
    const hosts = external ? await liveTlsHosts(cfg) : prev.tlsHosts;
    const address = external ? new URL(cfg.apiUrl).hostname.replace(/^\[|\]$/g, '') : cfg.apiHost || await targets[cfg.mode].address(ctx, cfg);
    if (!address || !hosts.length) return;
    const certs = [];
    for (const host of hosts.slice(0, 50)) {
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
    const cfg = { ...normConfig(inst.config), instanceId: inst.id };
    const exposures = ctx.exposure ? await ctx.exposure.list() : [];
    const { config, published, skipped, ports, tlsHosts } = renderDynamic(cfg, await objects(inst.id), exposures);
    const dynamic = { name: 'dynamic.yml', content: toYaml(config), mode: 0o600 };
    const common = { published, skipped, tlsHosts, location: locationOf(cfg), dynamicHash: hash(dynamic.content) };
    if (cfg.mode === 'external') {
      // La cible couvre tout l'emplacement : le déplacer reste une action d'administrateur.
      const target = `external:${cfg.publishVia}:${cfg.hostRef}:${cfg.containerName}:${cfg.dynamicDir}`;
      return { ...common, cfg: { ...cfg, extraPorts: [] }, files: { dynamic }, staticHash: hash(target), target };
    }
    const files = { static: { name: 'traefik.yml', content: toYaml(renderStatic(cfg, targets[cfg.mode].DIR, ports)), mode: 0o600 }, dynamic };
    // Tout ce qui impose de recréer le service : configuration statique, version, cible et jeton DNS.
    const staticHash = hash(JSON.stringify([cfg.mode, cfg.hostRef, cfg.version, files.static.content, renderEnv(cfg)]));
    return { ...common, cfg: { ...cfg, extraPorts: ports }, files, staticHash, target: `${cfg.mode}:${cfg.hostRef}` };
  }

  /** Applique la configuration. `onlyIfChanged` : réconciliation silencieuse (job, événement d'exposition). */
  function apply(inst, { force = false, onlyIfChanged = false } = {}) {
    return serial(inst.id, async () => {
      const p = await plan(inst);
      const prev = await stateOf(inst.id);
      const external = p.cfg.mode === 'external';
      if (external && p.cfg.publishVia === 'none') {
        if (onlyIfChanged) return { changed: false, installed: prev?.installed === true };
        throw new TraefikError('PUBLISH_DISABLED');
      }
      // La réconciliation (job, événement, opérateur, IA) n'installe jamais et ne change jamais de cible : action d'administrateur.
      if (onlyIfChanged && (!prev?.installed || prev.target !== p.target)) return { changed: false, installed: prev?.installed === true };
      const recreate = force || !prev?.installed || prev.staticHash !== p.staticHash;
      if (onlyIfChanged && !recreate && prev.dynamicHash === p.dynamicHash) return { changed: false, installed: true };
      if (external) await api(p.cfg, '/api/overview'); // API joignable avant d'écrire quoi que ce soit
      try {
        await targets[p.cfg.mode].apply(ctx, inst.id, p.cfg, p.files, { recreate });
        if (external) { if (!await watched(p.cfg)) throw new TraefikError('DIR_NOT_WATCHED'); }
        else if (await alive(p.cfg) === false) throw new TraefikError('API_UNREACHABLE');
      } catch (e) {
        await rollback(inst.id, p, prev, recreate);
        ctx.events.emit('traefik.apply_failed', { error: e.code ?? 'ERROR' }, { instanceId: inst.id, severity: 'warning' });
        throw e;
      }
      if (prev?.installed && prev.location && JSON.stringify(prev.location) !== JSON.stringify(p.location)) await unpublish(inst.id, prev.location);
      await setState(inst.id, { installed: true, location: p.location, target: p.target, staticHash: p.staticHash, dynamicHash: p.dynamicHash, dynamic: p.files.dynamic.content, static: p.files.static?.content ?? null, version: p.cfg.version, extraPorts: p.cfg.extraPorts, tlsHosts: p.tlsHosts, certs: [], certCheckedAt: null, published: p.published, skipped: p.skipped, appliedAt: new Date() });
      ctx.events.emit('traefik.applied', { routes: p.published.length }, { instanceId: inst.id });
      return { changed: true, installed: true, published: p.published, skipped: p.skipped };
    });
  }

  return {
    apply,
    api,
    async status(inst) {
      const s = await stateOf(inst.id);
      const external = inst.config?.mode === 'external';
      const publishVia = inst.config?.publishVia || 'none';
      let domains = [];
      let dashboardUrl = null; // jamais d'identifiants dans le lien : le navigateur les demande (authentification de l'API)
      try {
        const cfg = normConfig(inst.config);
        domains = [cfg.baseDomain, ...cfg.extraDomains].filter(Boolean);
        if (external) dashboardUrl = `${cfg.apiUrl.replace(/\/(api|dashboard)?$/, '')}/dashboard/`;
        else if (s?.installed) {
          const host = cfg.apiHost || await targets[cfg.mode].address(ctx, cfg).catch(() => null);
          if (host) dashboardUrl = `http://${host.includes(':') ? `[${host}]` : host}:${cfg.apiPort}/dashboard/`;
        }
      } catch { /* configuration invalide : ni domaines ni tableau de bord */ }
      return { external, domains, dashboardUrl, publishing: !external || publishVia !== 'none', logs: !external || publishVia === 'docker', installed: s?.installed === true, appliedAt: s?.appliedAt ?? null, published: s?.published ?? [], skipped: s?.skipped ?? [], health: s?.health ?? null, certs: s?.certs ?? [] };
    },
    /** Santé (job) : { status } du scheduler ; événement seulement aux transitions. */
    async health(inst) {
      const cfg = normConfig(inst.config);
      const prev = await stateOf(inst.id);
      if (!prev?.installed && cfg.mode !== 'external') return { status: 'ok' };
      let health;
      try {
        const o = await api(cfg, '/api/overview');
        const sum = (k) => (o?.http?.routers?.[k] ?? 0) + (o?.http?.services?.[k] ?? 0) + (o?.http?.middlewares?.[k] ?? 0);
        health = { status: sum('errors') ? 'degraded' : 'ok', routers: o?.http?.routers?.total ?? 0, services: o?.http?.services?.total ?? 0, errors: sum('errors'), warnings: sum('warnings') };
      } catch (e) { health = { status: 'down', error: e.code ?? 'ERROR' }; }
      if (health.status !== prev?.health?.status && (prev?.health || health.status !== 'ok')) {
        ctx.events.emit(health.status === 'ok' ? 'traefik.recovered' : 'traefik.unhealthy', { status: health.status }, { instanceId: inst.id, severity: health.status === 'ok' ? 'info' : 'warning' });
      }
      await setState(inst.id, { health: { ...health, at: new Date() } });
      if (health.status !== 'down') await checkCerts(inst, cfg, prev ?? {});
      return { status: health.status };
    },
    async uninstall(inst) {
      return serial(inst.id, async () => {
        const location = (await stateOf(inst.id))?.location;
        if (location) await targets.external.uninstall(ctx, inst.id, location);
        else {
          const cfg = normConfig(inst.config);
          if (cfg.mode !== 'external') await targets[cfg.mode].uninstall(ctx, inst.id, cfg);
        }
        await setState(inst.id, { location: null, installed: false, published: [], skipped: [], health: null });
        return { ok: true };
      });
    },
    async logs(inst, { tail = 200 } = {}) {
      const cfg = normConfig(inst.config);
      // Journaux seulement là où un administrateur a déjà installé ou publié.
      const s = await stateOf(inst.id);
      const same = cfg.mode === 'external' ? JSON.stringify(s?.location) === JSON.stringify(locationOf(cfg)) : s?.target === `${cfg.mode}:${cfg.hostRef}`;
      if (!same) throw new TraefikError('NOT_INSTALLED');
      return { lines: await targets[cfg.mode].logs(ctx, inst.id, cfg, { tail: Math.max(1, Math.min(Number(tail) || 200, 1000)) }) };
    },
    /** Routeurs et services vus par l'API : champs choisis, jamais les middlewares (hashs) ni d'identifiants d'URL. */
    async live(inst) {
      const cfg = normConfig(inst.config);
      const [http, tcp, services] = await Promise.all(['/api/http/routers', '/api/tcp/routers', '/api/http/services'].map((p) => list(cfg, p)));
      const bare = (u) => { try { const x = new URL(u); return `${x.protocol}//${x.host}${x.pathname}`; } catch { return null; } };
      const router = (protocol) => (r) => ({ protocol, name: r.name, rule: r.rule ?? '', service: r.service ?? '', provider: r.provider ?? '', status: r.status ?? '', tls: !!r.tls });
      return {
        routers: [...http.map(router('http')), ...tcp.map(router('tcp'))],
        services: services.map((s) => ({ name: s.name, provider: s.provider ?? '', status: s.status ?? '', urls: (s.loadBalancer?.servers ?? []).map((x) => bare(x.url)).filter(Boolean) })),
      };
    },
    async listObjects(inst) { return (await objects(inst.id)).map(publicObject); },
    async saveObject(inst, kind, input) {
      if (inst.config?.mode === 'external' && (inst.config.publishVia || 'none') === 'none') throw new TraefikError('PUBLISH_DISABLED');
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
