// Installeur propre au module : topologie mono-nœud ou cluster, Docker ou natif, via les cibles SSH déclarées (ssh:federate).
// État de suivi en mémoire (50 derniers). Journal sans secret ; la clé admin S3 reste côté serveur (jamais renvoyée).
import { randomBytes, randomUUID } from 'node:crypto';
import { SwError } from './config.js';
import { normalizeSpec, endpoints, buildScript, installOrder, EXIT_CODES, containerName } from './plan.js';
import { resolveTarget, toSshTarget, sudoParts, scrub } from './shell.js';

const MAX_KEPT = 50;
const READY_MS = 120_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function makeInstaller(ctx, client) {
  const runs = new Map();
  const view = (r) => ({ installId: r.id, name: r.name, status: r.status, step: r.step, percent: r.percent, code: r.code, instanceId: r.instanceId, log: r.log.slice(-60) });

  async function targets(components) {
    const out = {}; const hosts = {};
    for (const id of new Set((components ?? []).map((c) => String(c?.target ?? '')))) {
      const t = await resolveTarget(ctx, id);
      if (t.osType && t.osType !== 'linux') throw new SwError('UNSUPPORTED_TARGET', 409);
      out[id] = t; hosts[id] = t.host;
    }
    return { out, hosts };
  }

  /** Cibles SSH Linux disponibles (sans secret). */
  async function listTargets() {
    if (!ctx.federation) return [];
    return (await ctx.federation.list()).filter((t) => !t.osType || t.osType === 'linux').map((t) => ({ id: t.sourceInstanceId, name: t.name, host: t.host, status: t.status ?? null }));
  }

  /** Bases PostgreSQL/MongoDB des instances OlogicOS utilisables comme magasin du filer (sans secret). */
  async function listDatabases() {
    return ctx.databases ? (await ctx.databases.list()).filter((d) => d.engine === 'postgres' || d.engine === 'mongodb') : [];
  }

  /** Identifiants du magasin (backend uniquement) : résolus depuis l'instance choisie, jamais renvoyés. */
  async function resolveStore(fs) {
    if (!ctx.databases) throw new SwError('DB_FEDERATION_UNAVAILABLE', 409);
    if (!fs || typeof fs.instanceId !== 'string' || !fs.instanceId || fs.instanceId.length > 80) throw new SwError('INVALID_INPUT', 400);
    const known = (await ctx.databases.list()).find((d) => d.sourceInstanceId === fs.instanceId && (d.engine === 'postgres' || d.engine === 'mongodb'));
    if (!known) throw new SwError('DB_SOURCE_NOT_FOUND', 404);
    let db;
    try { db = await ctx.databases.resolve(fs.instanceId); } catch { throw new SwError('DB_SOURCE_NOT_FOUND', 404); }
    return { ...db, database: typeof fs.database === 'string' && fs.database ? fs.database : 'seaweedfs' };
  }

  async function start({ name, filerStore, ...rest }, user = null) {
    if (typeof name !== 'string' || !name.trim() || name.length > 80) throw new SwError('INVALID_INPUT', 400);
    const { out: tmap, hosts } = await targets(rest.components);
    const store = filerStore ? await resolveStore(filerStore) : null;
    const spec = normalizeSpec(rest, hosts, store);
    if ([...runs.values()].some((r) => r.status === 'running')) throw new SwError('INSTALL_IN_PROGRESS', 409);
    const ep = endpoints(spec);
    const key = { accessKey: randomBytes(10).toString('hex').toUpperCase(), secretKey: randomBytes(24).toString('base64url') };
    const r = { id: randomUUID(), name: name.trim(), status: 'running', step: 'start', percent: 0, code: null, instanceId: null, log: [] };
    runs.set(r.id, r);
    while (runs.size > MAX_KEPT) runs.delete(runs.keys().next().value);
    const add = (l) => { r.log.push(String(l).slice(0, 300)); };
    const state = (step, percent) => { r.step = step; r.percent = percent; };

    (async () => {
      try {
        const order = installOrder(spec);
        let i = 0;
        for (const c of order) {
          state(`install:${c.role}`, 5 + Math.round((i / order.length) * 70)); i += 1;
          const t = tmap[c.target];
          const { prefix, pre } = sudoParts(t, true);
          const secrets = [key.secretKey, t.password, t.secondaryPassword, store?.password, store?.uri];
          add(`${c.role} @ ${c.host} (${c.method})`);
          let x;
          try { x = await ctx.connectors.ssh.exec(toSshTarget(t), `${prefix}sh -s`, { timeoutMs: 300_000, stdin: `${pre}${buildScript(c, spec, ep, key)}` }); }
          catch { throw new SwError('SSH_UNREACHABLE', 502); }
          if (x.code !== 0) {
            const code = EXIT_CODES[x.code] ?? (/password is required|sudo:/i.test(`${x.stderr}`) ? 'SUDO_REQUIRED' : 'INSTALL_FAILED');
            add(scrub(String(x.stderr).slice(-400), secrets));
            throw new SwError(code, 502);
          }
        }
        state('wait', 80);
        const deadline = Date.now() + READY_MS;
        while (!(await client.ping(ep.masterUrl, '/cluster/status'))) {
          if (Date.now() > deadline) throw new SwError('READY_TIMEOUT', 504);
          await sleep(2000);
        }
        for (const url of ep.filerUrls) while (!(await client.ping(url, '/'))) { if (Date.now() > deadline) throw new SwError('READY_TIMEOUT', 504); await sleep(2000); }
        state('create-instance', 92);
        const sh = ep.shellHost;
        const config = {
          masterUrl: ep.masterUrl, ...(ep.filerUrl ? { filerUrl: ep.filerUrl } : {}), ...(ep.s3Endpoint ? { s3Endpoint: ep.s3Endpoint } : {}),
          s3Region: 'us-east-1', deployMode: sh.method, sshTarget: sh.target, containerName: containerName(sh), useSudo: true,
        };
        let inst;
        try { inst = await ctx.instances.create({ name: r.name, config }); }
        catch (e) { throw new SwError(e?.statusCode === 402 ? 'LICENSE_LIMIT' : 'INSTANCE_CREATE_FAILED', e?.statusCode === 402 ? 402 : 500); }
        r.instanceId = String(inst.id ?? inst._id);
        r.status = 'completed'; state('done', 100);
        ctx.events.emit('seaweedfs.install_done', { instanceId: r.instanceId, name: r.name }, { instanceId: r.instanceId, severity: 'info' });
      } catch (e) {
        r.status = 'failed'; r.code = e instanceof SwError ? e.code : 'INSTALL_FAILED'; state('failed', 0);
        ctx.logger?.warn?.({ code: r.code }, 'Installation SeaweedFS échouée');
        ctx.events.emit('seaweedfs.install_aborted', { name: r.name, code: r.code }, { severity: 'warning' });
      }
    })();
    return { installId: r.id };
  }

  return { start, listTargets, listDatabases, get: (id) => { const r = runs.get(String(id)); return r ? view(r) : null; }, list: () => [...runs.values()].map(view) };
}
