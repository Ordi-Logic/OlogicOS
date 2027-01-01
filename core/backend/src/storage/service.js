import { Transform, PassThrough } from 'node:stream';
import { placementOf } from '../cluster/placement.js';
import { pipeline } from 'node:stream/promises';
import { levelFor, LEVELS } from './access.js';
import { DRIVER_LOADERS } from './drivers/index.js';
import { StorageError, toStorageError } from './errors.js';
import { createRemoteDriver } from './remote-driver.js';
import { normalizePath, checkName, join, basename, dirname, isWithin } from './paths.js';

const SYSTEM_DRIVERS = { 'local-fs': 'local', sftp: 'sftp', s3: 's3', gridfs: 'gridfs', 'google-drive': 'google-drive' };
const SSH_OS = new Set(['linux', 'freebsd']);
const MAX_PAGES = 1000;
const MAX_DEPTH = 64;
export const CONFLICTS = ['error', 'skip', 'overwrite', 'rename'];
const MOUNT_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Pilote fourni par un module : ses erreurs sont ramenées aux codes génériques. */
const guardDriver = (d) => ({
  capabilities: d.capabilities,
  ...Object.fromEntries(['list', 'stat', 'read', 'write', 'mkdir', 'rename', 'remove', 'close'].map((m) => [m, async (...a) => {
    try { return await d[m](...a); } catch (e) { throw toStorageError(e); }
  }])),
});

/**
 * Interface de fichiers standard du cœur. Trois familles de sources, adressées par une référence :
 *   `<moduleId>:<instanceId>`  instances d'un module qui déclare `federation.files`
 *   `system:<integrationId>`   connecteurs de stockage du hub d'intégrations
 *   `ssh:<instanceId>`         machines SSH fédérées (`federation.ssh`), en SFTP
 *   `mount:<moduleId>:<instanceId>:<id>`  dossiers montés par un module (`storage:mount`), qui fournit son propre pilote
 * Les droits sont vérifiés ici, à l'ouverture ; la configuration déchiffrée ne sort jamais du cœur.
 */
/** `a,b` -> ['a','b'] ; chaîne vide -> [] (aucun module) ; absent -> undefined (tous, anciennes instances). */
const parseModules = (v) => (typeof v === 'string' ? v.split(',').map((x) => x.trim()).filter(Boolean) : undefined);

export function createStorageService({ registry, instances, integrations = null, ssh = null, accessRepo, deps = {}, loaders = DRIVER_LOADERS, log = console, remoteLink = () => null }) {
  const providers = () => [...registry.values()].filter((e) => e.status === 'loaded' && e.manifest.federation?.files);
  /** moduleId → { list(instanceId) → [{ id, name }], open(instanceId, id) → pilote } (permission `storage:mount`). */
  const mounts = new Map();
  const registerMounts = (moduleId, provider) => { mounts.set(moduleId, provider); };

  /** Montages déclarés par les modules : maître seulement, droits réglés par l'administrateur, jamais publiés ni partagés. */
  async function mountSources() {
    const out = [];
    for (const [moduleId, provider] of mounts) {
      if (registry.get(moduleId)?.status !== 'loaded') continue;
      for (const inst of await instances.list({ moduleId })) {
        if (inst.enabled === false || inst.satelliteId || !placementOf(inst).nodes.includes(null)) continue;
        let items;
        try { items = await provider.list(String(inst.id)); } catch (e) { log.warn?.({ moduleId, code: e?.code }, 'Stockage : montages illisibles'); continue; }
        for (const m of items ?? []) {
          if (!MOUNT_ID.test(String(m.id))) continue;
          const ref = `mount:${moduleId}:${inst.id}:${m.id}`;
          const { operator, ai } = (await accessRepo.get(ref)) ?? {};
          out.push({
            ref, kind: 'mount', name: `${m.name} · ${inst.name}`, type: 'project', policy: { operator, ai }, node: null,
            resolve: async () => ({ type: 'project', driver: () => provider.open(String(inst.id), String(m.id)) }),
          });
        }
      }
    }
    return out;
  }

  /** Toutes les sources, avec leur politique : usage interne (contient `resolve`). */
  async function sources() {
    const out = [];
    for (const e of providers()) {
      const m = e.manifest.federation.files;
      for (const inst of await instances.list({ moduleId: e.moduleId })) {
        if (inst.enabled === false) continue;
        out.push({
          ref: `${e.moduleId}:${inst.id}`, kind: 'module', name: inst.name, type: String(inst.config?.[m.protocolKey] ?? ''),
          policy: { operator: inst.config?.[m.operatorAccessKey], ai: inst.config?.[m.aiAccessKey], serve: m.serveAccessKey ? inst.config?.[m.serveAccessKey] : undefined, share: m.shareAccessKey ? inst.config?.[m.shareAccessKey] : undefined, shareModules: m.shareModulesKey ? parseModules(inst.config?.[m.shareModulesKey]) : undefined },
          node: inst.satelliteId ? String(inst.satelliteId) : null,
          // Nœuds depuis lesquels la source est accessible (placement multi-nœuds du gestionnaire de fichiers ; null = maître).
          nodes: placementOf(inst).nodes,
          resolve: async ({ local = false } = {}) => {
            const { config, satelliteId } = await instances.getDecrypted(inst.id, e.moduleId);
            // Instance déléguée à un satellite : les opérations s'exécutent sur le site (le disque ou le partage n'est pas joignable d'ici).
            return { type: String(config[m.protocolKey]), config, scope: null, ...(satelliteId && !local ? { remote: { satelliteId: String(satelliteId), instanceId: String(inst.id) } } : {}) };
          },
        });
      }
    }
    if (integrations) {
      for (const o of await integrations.options({ category: 'storage' })) {
        if (!o.enabled || !SYSTEM_DRIVERS[o.driver]) continue;
        const ref = `system:${o.id}`;
        out.push({
          ref, kind: 'system', name: o.name, type: SYSTEM_DRIVERS[o.driver], policy: (await accessRepo.get(ref)) ?? {}, node: null,
          resolve: async () => ({ type: SYSTEM_DRIVERS[o.driver], config: (await integrations.getDecrypted(o.id)).config, scope: o.id }),
        });
      }
    }
    if (ssh) {
      for (const t of await ssh.list()) {
        if (!SSH_OS.has(t.osType)) continue;
        const ref = `ssh:${t.sourceInstanceId}`;
        out.push({
          ref, kind: 'ssh', name: t.name, type: 'sftp', policy: (await accessRepo.get(ref)) ?? {}, node: null,
          resolve: async () => {
            const r = await ssh.resolve(t.sourceInstanceId);
            return { type: 'sftp', config: { host: r.host, port: r.port, username: r.username, password: r.password, privateKey: r.privateKey, hostKeySha256: r.hostKeySha256, basePath: '/' }, scope: null };
          },
        });
      }
    }
    out.push(...await mountSources());
    return out;
  }

  async function createDriver(type, config, scope = null) {
    const load = Object.hasOwn(loaders, type) ? loaders[type] : null;
    if (!load) throw new StorageError('UNSUPPORTED');
    try {
      const mod = await load();
      return await mod.create(config, { ...deps, scopeInstanceId: scope });
    } catch (e) { throw toStorageError(e); }
  }

  /** gridfs (base du maître) et les connecteurs du hub ne se délèguent pas : le satellite n'a ni MongoDB ni configuration du maître. */
  async function createRemote({ type, config, remote }) {
    if (type === 'gridfs' || !Object.hasOwn(loaders, type)) throw new StorageError('UNSUPPORTED');
    try { return await createRemoteDriver({ link: remoteLink(), ...remote, type, config }); } catch (e) { throw toStorageError(e); }
  }

  /** Un site publié ne voit que les sources de SON nœud (maître = `null`, satellite = son id) : jamais de relais entre nœuds. */
  const sameNode = (caller, s) => (caller?.serve !== true && caller?.share !== true) || (s.nodes ?? [s.node]).includes(caller.node ?? null);

  async function list(caller) {
    return (await sources()).filter((s) => sameNode(caller, s))
      .map((s) => ({ ref: s.ref, kind: s.kind, name: s.name, type: s.type, access: levelFor(caller, s.policy) }))
      .filter((s) => s.access !== 'none')
      .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
  }

  async function open(caller, ref, { write = false } = {}) {
    const src = (await sources()).find((s) => s.ref === ref && sameNode(caller, s));
    const access = src ? levelFor(caller, src.policy) : 'none';
    // Une source invisible et une source inexistante sont indiscernables.
    if (access === 'none') throw new StorageError('NOT_FOUND');
    if (write && access !== 'write') throw new StorageError('READ_ONLY');
    let resolved;
    try { resolved = await src.resolve({ local: caller?.serve === true || caller?.share === true }); } catch (e) { log.warn?.({ ref, code: e?.code }, 'Stockage : configuration illisible'); throw new StorageError('NOT_CONFIGURED'); }
    let driver;
    if (resolved.driver) {
      try { driver = guardDriver(await resolved.driver()); } catch (e) { throw toStorageError(e); }
    } else driver = resolved.remote ? await createRemote(resolved) : await createDriver(resolved.type, resolved.config, resolved.scope);
    return makeHandle({ ref, name: src.name, kind: src.kind, type: resolved.type, access }, driver);
  }

  /** Test d'une configuration non enregistrée : connexion + listage de la racine. Ne lève jamais. */
  async function test(type, config) {
    const started = Date.now();
    let driver = null;
    try {
      driver = await createDriver(type, config);
      await driver.list('', {});
      return { ok: true, latencyMs: Date.now() - started };
    } catch (e) {
      return { ok: false, latencyMs: Date.now() - started, code: toStorageError(e).code };
    } finally { await driver?.close().catch(() => {}); }
  }

  async function setPolicy(ref, { operator, ai, serve }) {
    if (!LEVELS.includes(operator) || !LEVELS.includes(ai) || (serve !== undefined && !['none', 'read'].includes(serve))) throw new StorageError('INVALID_INPUT');
    const src = (await sources()).find((s) => s.ref === ref && s.kind !== 'module');
    if (!src) throw new StorageError('NOT_FOUND');
    const next = { operator, ai, serve: serve ?? (src.policy.serve === 'read' ? 'read' : 'none') };
    await accessRepo.set(ref, next);
    return { ref, ...next };
  }
  const policies = async () => (await sources()).filter((s) => s.kind !== 'module')
    .map((s) => ({ ref: s.ref, kind: s.kind, name: s.name, type: s.type, operator: s.policy.operator ?? 'none', ai: s.policy.ai ?? 'none', serve: s.policy.serve === 'read' ? 'read' : 'none' }));

  /**
   * Publication depuis un satellite : les sources (instances de module assignées à CE satellite, marquées `serve: read`) que son agent peut
   * lire LOCALEMENT. La configuration déchiffrée ne sort que vers le satellite qui porte l'instance (`satellites/service-gateway.js`).
   */
  const publishable = async (node) => (await sources()).filter((s) => s.kind === 'module' && (s.nodes ?? [s.node]).includes(String(node)) && s.policy.serve === 'read');
  const serveSources = async (node) => (await publishable(node)).map(({ ref, name, type }) => ({ ref, name, type }));
  /** Partage (SMB) : sources de CE nœud dont le plafond `share` n'est pas `none`, avec leur niveau. */
  const shareable = async (node, by) => (await sources()).filter((s) => s.kind === 'module' && (s.nodes ?? [s.node]).includes(String(node)) && ['read', 'write'].includes(levelFor({ share: true, by }, s.policy)));
  const shareSources = async (node, by) => (await shareable(node, by)).map(({ ref, name, type, policy }) => ({ ref, name, type, access: policy.share }));
  async function shareResolve(node, ref, by) {
    const src = (await shareable(node, by)).find((s) => s.ref === ref);
    if (!src) throw new StorageError('NOT_FOUND');
    try { const r = await src.resolve({ local: true }); return { name: src.name, type: r.type, config: r.config, access: src.policy.share }; } catch { throw new StorageError('NOT_CONFIGURED'); }
  }
  async function serveResolve(node, ref) {
    const src = (await publishable(node)).find((s) => s.ref === ref);
    if (!src) throw new StorageError('NOT_FOUND');
    try { const r = await src.resolve({ local: true }); return { name: src.name, type: r.type, config: r.config }; } catch { throw new StorageError('NOT_CONFIGURED'); }
  }

  return { registerMounts, list, open, test, transfer, policies, setPolicy, serveSources, serveResolve, shareSources, shareResolve, levelOf: async (caller, ref) => levelFor(caller, (await sources()).find((s) => s.ref === ref)?.policy ?? {}) };
}

/** Handle ouvert sur un stockage : chemins normalisés, droits appliqués, opérations récursives communes à tous les pilotes. */
export function makeHandle(info, driver) {
  const writable = () => { if (info.access !== 'write') throw new StorageError('READ_ONLY'); };
  const notRoot = (p) => { if (!p) throw new StorageError('INVALID_INPUT'); return p; };
  const statOrNull = (p) => driver.stat(p).catch((e) => { if (e.code === 'NOT_FOUND') return null; throw e; });
  const assertParentDir = async (p) => {
    const d = dirname(p);
    if (d && (await driver.stat(d)).type !== 'dir') throw new StorageError('NOT_DIR');
  };

  async function listAll(p) {
    const out = []; let cursor = null;
    for (let i = 0; i < MAX_PAGES; i++) {
      const r = await driver.list(p, { cursor });
      out.push(...r.entries);
      cursor = r.cursor;
      if (!cursor) return out;
    }
    throw new StorageError('TOO_LARGE');
  }

  /** Parcours en profondeur, dossier avant contenu. Les liens sont rapportés mais jamais suivis. */
  async function* walk(p, { signal } = {}, depth = 0) {
    if (depth > MAX_DEPTH) throw new StorageError('TOO_LARGE');
    for (const e of await listAll(p)) {
      if (signal?.aborted) throw new StorageError('ABORTED');
      yield e;
      if (e.type === 'dir') yield* walk(e.path, { signal }, depth + 1);
    }
  }

  return {
    ...info,
    capabilities: driver.capabilities,
    list: (path, opts = {}) => driver.list(normalizePath(path), { cursor: opts.cursor ?? null }),
    listAll: (path) => listAll(normalizePath(path)),
    walk: (path, opts) => walk(normalizePath(path), opts),
    async stat(path) {
      const p = normalizePath(path);
      return p ? driver.stat(p) : { name: '', path: '', type: 'dir', size: null, modifiedAt: null };
    },
    /** `opts.range = { start, end }` (octets, `end` inclus) : natif si `capabilities.range`, sinon les octets avant `start` sont lus et jetés. */
    async read(path, opts = {}) {
      const p = notRoot(normalizePath(path));
      const { range, ...rest } = opts;
      if (!range) return driver.read(p, rest);
      const start = Number(range.start); const end = Number(range.end);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start) throw new StorageError('INVALID_INPUT');
      if (driver.capabilities.range) return driver.read(p, { ...rest, range: { start, end } });
      const r = await driver.read(p, rest);
      let seen = 0;
      const cut = new Transform({
        transform(chunk, _enc, cb) {
          const from = Math.max(0, start - seen); const to = Math.min(chunk.length, end + 1 - seen);
          seen += chunk.length;
          if (to > from) this.push(chunk.subarray(from, to));
          if (seen > end) { this.push(null); r.stream.destroy(); }
          cb();
        },
      });
      r.stream.on('error', (e) => cut.destroy(e));
      cut.once('close', () => r.stream.destroy()); // `pipe` ne ferme pas la source quand le consommateur abandonne
      return { stream: r.stream.pipe(cut), size: r.size };
    },
    async write(path, stream, { overwrite = false, size = null, signal } = {}) {
      try {
        writable();
        const p = notRoot(normalizePath(path));
        await assertParentDir(p);
        const cur = await statOrNull(p);
        if (cur && (!overwrite || cur.type !== 'file')) throw new StorageError('EXISTS');
        await driver.write(p, stream, { size, signal });
      } catch (e) {
        stream.destroy?.();
        throw signal?.aborted ? new StorageError('ABORTED') : toStorageError(e);
      }
    },
    async mkdir(path) {
      writable();
      const p = notRoot(normalizePath(path));
      await assertParentDir(p);
      if (await statOrNull(p)) throw new StorageError('EXISTS');
      await driver.mkdir(p);
    },
    async rename(from, to) {
      writable();
      const [a, b] = [notRoot(normalizePath(from)), notRoot(normalizePath(to))];
      if (a === b) return;
      if (isWithin(a, b)) throw new StorageError('INVALID_INPUT');
      await driver.stat(a);
      await assertParentDir(b);
      if (await statOrNull(b)) throw new StorageError('EXISTS');
      await driver.rename(a, b);
    },
    async remove(path, { recursive = false, signal } = {}) {
      writable();
      const p = notRoot(normalizePath(path));
      const st = await driver.stat(p);
      if (st.type === 'dir') {
        const children = await listAll(p);
        if (children.length && !recursive) throw new StorageError('NOT_EMPTY');
        const all = [];
        for await (const e of walk(p, { signal })) all.push(e);
        for (const e of all.reverse()) {
          if (signal?.aborted) throw new StorageError('ABORTED');
          // Un dossier virtuel sans marqueur disparaît avec son dernier fichier.
          await driver.remove(e.path).catch((err) => { if (!(e.type === 'dir' && err.code === 'NOT_FOUND')) throw err; });
        }
        await driver.remove(p).catch((err) => { if (!(driver.capabilities.mkdir === 'virtual' && err.code === 'NOT_FOUND')) throw err; });
      } else await driver.remove(p);
    },
    /** Recherche par nom (sous-chaîne, insensible à la casse), bornée en résultats et en entrées visitées. */
    async search(path, query, { limit = 200, maxScan = 20_000, signal } = {}) {
      const needle = String(query).toLocaleLowerCase();
      const results = []; let scanned = 0;
      for await (const e of walk(normalizePath(path), { signal })) {
        if (++scanned > maxScan) return { results, truncated: true };
        if (e.name.toLocaleLowerCase().includes(needle)) {
          results.push(e);
          if (results.length >= limit) return { results, truncated: true };
        }
      }
      return { results, truncated: false };
    },
    close: () => driver.close(),
  };
}

async function freeName(dst, path) {
  const dir = dirname(path); const name = basename(path);
  const dot = name.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let i = 1; i < 1000; i++) {
    const candidate = join(dir, `${stem} (${i})${ext}`);
    if (!(await dst.stat(candidate).then(() => true, (e) => { if (e.code === 'NOT_FOUND') return false; throw e; }))) return candidate;
  }
  throw new StorageError('EXISTS');
}

/**
 * Copie ou déplace `srcPath` (fichier ou dossier) du handle `src` vers le chemin `dstPath` du handle `dst`.
 * Déplacement entre stockages : un fichier source n'est effacé qu'après relecture de la taille à destination,
 * et seulement une fois TOUS les fichiers copiés. Un échec ou une annulation laisse la source intacte.
 * `sameStorage` : les deux handles désignent le même stockage (renommage natif, garde anti-copie dans soi-même).
 */
export async function transfer(src, srcPath, dst, dstPath, { move = false, conflict = 'error', signal, onProgress = () => {} } = {}) {
  if (!CONFLICTS.includes(conflict)) throw new StorageError('INVALID_INPUT');
  const from = normalizePath(srcPath);
  let to = normalizePath(dstPath);
  if (!from || !to) throw new StorageError('INVALID_INPUT');
  checkName(basename(to));
  const same = src.ref === dst.ref;
  const root = await src.stat(from);
  if (root.type === 'link') throw new StorageError('UNSUPPORTED');
  if (same && root.type === 'dir' && from !== to && isWithin(from, to)) throw new StorageError('INVALID_INPUT');
  const exists = (p) => dst.stat(p).catch((e) => { if (e.code === 'NOT_FOUND') return null; throw e; });

  const top = await exists(to);
  if (top && conflict === 'rename') to = await freeName(dst, to);
  else if (same && from === to) throw new StorageError('INVALID_INPUT');
  else if (top && conflict === 'error') throw new StorageError('EXISTS');

  if (move && same && (!top || conflict === 'rename')) {
    await src.rename(from, to);
    onProgress({ files: 1, totalFiles: 1, bytes: 0, totalBytes: 0 });
    return { files: 1, skipped: 0, bytes: 0, path: to };
  }

  const dirs = []; const files = []; let links = 0;
  if (root.type === 'file') files.push({ from, to, size: root.size });
  else {
    dirs.push({ from, to });
    for await (const e of src.walk(from, { signal })) {
      const target = to + e.path.slice(from.length);
      if (e.type === 'dir') dirs.push({ from: e.path, to: target });
      else if (e.type === 'file') files.push({ from: e.path, to: target, size: e.size });
      else links++;
    }
  }
  const state = { files: 0, totalFiles: files.length, bytes: 0, totalBytes: files.reduce((n, f) => n + (f.size ?? 0), 0) };
  onProgress({ ...state });
  for (const d of dirs) {
    const cur = await exists(d.to);
    if (cur && cur.type !== 'dir') throw new StorageError('EXISTS');
    if (!cur) await dst.mkdir(d.to);
  }
  const copied = []; let skipped = links;
  for (const f of files) {
    if (signal?.aborted) throw new StorageError('ABORTED');
    const cur = await exists(f.to);
    if (cur && conflict !== 'overwrite') {
      if (conflict === 'error') throw new StorageError('EXISTS');
      skipped++; state.files++; onProgress({ ...state }); continue;
    }
    const { stream } = await src.read(f.from, { signal });
    let sent = 0;
    const meter = new Transform({ transform(chunk, _e, cb) { sent += chunk.length; state.bytes += chunk.length; onProgress({ ...state }); cb(null, chunk); } });
    const body = new PassThrough();
    const pump = pipeline(stream, meter, body, { signal });
    pump.catch(() => {}); // l'erreur remonte par `write`, qui lit `body`
    try {
      await dst.write(f.to, body, { overwrite: conflict === 'overwrite', size: f.size, signal });
      await pump;
    } catch (e) {
      stream.destroy?.();
      throw signal?.aborted ? new StorageError('ABORTED') : toStorageError(await pump.then(() => e, (cause) => (cause?.code === 'ERR_STREAM_PREMATURE_CLOSE' ? e : cause)));
    }
    if (move) {
      const written = await dst.stat(f.to);
      if (written.size !== sent || (f.size !== null && f.size !== sent)) throw new StorageError('FAILED');
    }
    copied.push(f.from);
    state.files++; onProgress({ ...state });
  }

  if (move) {
    if (signal?.aborted) throw new StorageError('ABORTED');
    for (const p of copied) await src.remove(p);
    // Les dossiers ne partent que vides : un fichier ignoré (conflit, lien, ajout entre-temps) les conserve.
    for (const d of dirs.reverse()) await src.remove(d.from).catch((e) => { if (!['NOT_EMPTY', 'NOT_FOUND'].includes(e.code)) throw e; });
  }
  return { files: copied.length, skipped, bytes: state.bytes, path: to };
}
