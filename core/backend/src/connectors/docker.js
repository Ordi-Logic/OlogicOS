import { createHash } from 'node:crypto';
import { tarFiles } from './tar.js';
import { Agent } from 'node:http';
import { lazyRequire } from './lazy.js';
import { ConnectorError, assertHost, assertPort, redact } from './errors.js';
import { normalizeFingerprint } from './ssh.js';

// ssh2 et dockerode (lourds) ne sont chargés qu'au premier client Docker réellement ouvert.
const loadSsh2 = lazyRequire('ssh2');
const loadDockerode = lazyRequire('dockerode');

const sha = (s) => createHash('sha256').update(s).digest('hex');

export const CONNECTION_TYPES = ['ssh', 'local-socket', 'tcp-proxy'];
const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const IMAGE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,255}$/;
const DEFAULT_SOCKETS = ['/var/run/docker.sock', '/run/docker.sock', '//./pipe/docker_engine'];
const USER_SOCKET = /^\/run\/user\/\d{1,10}\/docker\.sock$/;

const assertId = (id) => { if (typeof id !== 'string' || !ID.test(id)) throw new ConnectorError('INVALID_TARGET', 'identifiant de conteneur invalide'); return id; };
const BUILD_MAX_MS = 30 * 60_000; // plafond global d'une construction
const LONG_TIMEOUT_MS = 10 * 60_000; // nettoyage, suppression, arrêt : la réponse n'arrive qu'à la fin du travail du démon
const assertImage = (id) => { if (typeof id !== 'string' || !IMAGE_ID.test(id)) throw new ConnectorError('INVALID_TARGET', 'identifiant d\'image invalide'); return id; };

/** Chemin de socket autorisé : absolu, sans `..`, dans la liste blanche (env DOCKER_SOCKET_ALLOWED, séparée par des virgules). */
export function assertSocketPath(p, allowed = (process.env.DOCKER_SOCKET_ALLOWED ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
  if (typeof p !== 'string' || p.length > 255 || p.includes('\0') || p.split('/').includes('..')) throw new ConnectorError('INVALID_TARGET', 'socketPath invalide');
  if (!p.startsWith('/') && !p.startsWith('//./pipe/')) throw new ConnectorError('INVALID_TARGET', 'socketPath invalide');
  if (![...DEFAULT_SOCKETS, ...allowed].includes(p) && !USER_SOCKET.test(p)) throw new ConnectorError('INVALID_TARGET', 'socketPath non autorisé');
  return p;
}

/**
 * Démultiplexeur du flux de logs Docker (trames de 8 octets : [type,0,0,0,taille BE32] + charge).
 * Retourne push(Buffer) → émet onFrame('stdout'|'stderr', Buffer). Tolère les trames coupées entre deux chunks.
 */
export function createDemuxer(onFrame) {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    while (buf.length >= 8) {
      const size = buf.readUInt32BE(4);
      if (buf[0] > 2 || buf[1] !== 0 || size > 16 * 1024 * 1024) { // flux non multiplexé ou corrompu : traité comme du texte brut
        onFrame('stdout', buf); buf = Buffer.alloc(0); return;
      }
      if (buf.length < 8 + size) break;
      onFrame(buf[0] === 2 ? 'stderr' : 'stdout', buf.subarray(8, 8 + size));
      buf = buf.subarray(8 + size);
    }
  };
}

/** Découpe un texte en lignes en conservant le fragment final incomplet. */
function lineSplitter(emit) {
  let rest = '';
  return {
    push(text) { const parts = (rest + text).split('\n'); rest = parts.pop(); for (const l of parts) emit(l.replace(/\r$/, '')); },
    flush() { if (rest) { emit(rest.replace(/\r$/, '')); rest = ''; } },
  };
}

/** Classe une erreur dockerode / ssh2 / réseau en ConnectorError sans jamais exposer le message brut ni un secret. */
export function mapError(e) {
  if (e instanceof ConnectorError) return e;
  const status = e?.statusCode;
  const msg = String(e?.message ?? '');
  const code = e?.code;
  let c = 'PROTOCOL';
  if (status === 404) c = 'NOT_FOUND';
  else if (status === 409) c = 'CONFLICT';
  else if (status === 401 || status === 403) c = 'AUTH';
  else if (status === 304) c = 'NOT_MODIFIED';
  else if (e?.hostMismatch) c = 'HOST_KEY';
  else if (/authentication|All configured authentication methods failed|passphrase|Cannot parse privateKey|Unsupported key format/i.test(msg)) c = 'AUTH';
  else if (/timed? ?out|ETIMEDOUT/i.test(msg) || code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') c = 'TIMEOUT';
  else if (/certificate|SSL|TLS|self[- ]signed|unable to verify/i.test(msg) || /^ERR_TLS|CERT_|DEPTH_ZERO/.test(String(code))) c = 'TLS';
  else if (['ECONNREFUSED', 'ENOENT', 'EACCES', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'ECONNRESET', 'EPIPE', 'EAI_AGAIN'].includes(code)) c = 'CONNECT';
  else if (/ssh|handshake|connect/i.test(msg)) c = 'CONNECT';
  const err = new ConnectorError(c, c === 'PROTOCOL' || c === 'NOT_FOUND' || c === 'CONFLICT' ? 'erreur Docker' : redact(msg).slice(0, 200).replace(/\s+/g, ' '), { cause: e });
  if (status) err.statusCode = status;
  return err;
}

/**
 * Transport SSH persistant pour dockerode : un seul client ssh2 par cible, un canal `docker system dial-stdio`
 * par requête HTTP (comme `docker -H ssh://`). Identifiants EN MÉMOIRE uniquement : aucun fichier, aucun agent SSH.
 */
function createSshTransport(t, { connectTimeoutMs, log }) {
  let client = null; let ready = null; let hostMismatch = false;
  const pin = t.hostKeySha256 ? normalizeFingerprint(t.hostKeySha256) : null;
  if (!pin) log.warn({ host: t.host }, 'Docker SSH : clé d\'hôte non épinglée (hostKeySha256 absent)');

  function connect() {
    const { Client } = loadSsh2();
    const c = new Client();
    const p = new Promise((resolve, reject) => {
      c.once('ready', () => resolve(c));
      c.once('error', (e) => { if (hostMismatch) e.hostMismatch = true; reject(e); });
      c.once('close', () => reject(new Error('connexion SSH fermée')));
    });
    p.catch(() => {});
    c.on('error', () => { if (client === c) { client = null; ready = null; } }); // erreurs tardives : reconnexion au prochain appel
    c.on('close', () => { if (client === c) { client = null; ready = null; } });
    c.connect({
      host: t.host, port: t.port ?? 22, username: t.username,
      ...(t.password ? { password: t.password } : {}),
      ...(t.privateKey ? { privateKey: t.privateKey, passphrase: t.passphrase } : {}),
      readyTimeout: connectTimeoutMs, keepaliveInterval: 15_000, keepaliveCountMax: 3, tryKeyboard: false,
      hostHash: 'sha256',
      hostVerifier: (h) => { if (!pin) return true; const ok = h.toLowerCase() === pin; if (!ok) hostMismatch = true; return ok; },
    });
    client = c; ready = p;
    return p;
  }
  const getClient = () => (client && ready ? ready : connect());

  // keepAlive reste false : chaque socket est un canal `docker system dial-stdio` SSH, pas un socket TCP réutilisable.
  const agent = new Agent({ keepAlive: false, maxSockets: 20 });
  agent.createConnection = (_opts, cb) => {
    Promise.resolve().then(getClient).then((c) => c.exec('docker system dial-stdio', (err, stream) => {
      if (err) return cb(err);
      for (const m of ['setTimeout', 'setNoDelay', 'setKeepAlive', 'ref', 'unref']) if (typeof stream[m] !== 'function') stream[m] = () => stream;
      cb(null, stream);
    }), (e) => cb(e));
  };
  return { agent, close() { try { agent.destroy(); } catch { /* déjà détruit */ } try { client?.end(); } catch { /* idem */ } client = null; ready = null; } };
}

/**
 * Connecteur Docker : un client dockerode poolé par cible, 3 modes (socket local, SSH, proxy TCP/TLS).
 * target : { connectionType, socketPath | host, port, username, password | privateKey[, passphrase], hostKeySha256,
 *            tls: { enabled, ca, cert, key } }
 * Seule une liste blanche de méthodes est exposée (pas d'accès brut ; `exec` borné, retiré par le chargeur aux modules sans `docker:federate` ; création de conteneur/réseau/volume, pull et dépôt de fichiers bornés pour le déploiement).
 * `dockerFactory(options)` est injectable pour les tests.
 */
export function createDockerConnector({
  idleMs = 60_000, connectTimeoutMs = 10_000, requestTimeoutMs = 30_000, maxClients = 50, maxFollow = 100,
  maxLogBytes = 2 * 1024 * 1024, buildMaxMs = BUILD_MAX_MS, longTimeoutMs = LONG_TIMEOUT_MS, log = { warn() {} }, dockerFactory = (o) => new (loadDockerode())(o), allowedSockets,
} = {}) {
  const pool = new Map();
  let closed = false;
  let follows = 0;

  const keyOf = (t) => sha(JSON.stringify([t.connectionType, t.socketPath ?? null, t.host ?? null, t.port ?? null, t.username ?? null,
    t.password ? sha(t.password) : null, t.privateKey ? sha(t.privateKey) : null, t.passphrase ? sha(t.passphrase) : null, t.hostKeySha256 ?? null,
    t.tls?.enabled ? [sha(t.tls.ca ?? ''), sha(t.tls.cert ?? ''), sha(t.tls.key ?? '')] : null]));

  function validate(t) {
    if (!t || typeof t !== 'object') throw new ConnectorError('INVALID_TARGET', 'cible requise');
    if (!CONNECTION_TYPES.includes(t.connectionType)) throw new ConnectorError('INVALID_TARGET', 'connectionType invalide');
    if (t.connectionType === 'local-socket') assertSocketPath(t.socketPath, allowedSockets);
    else {
      assertHost(t.host);
      assertPort(t.port, t.connectionType === 'ssh' ? 22 : (t.tls?.enabled ? 2376 : 2375));
      if (t.connectionType === 'ssh') {
        if (typeof t.username !== 'string' || !t.username) throw new ConnectorError('INVALID_TARGET', 'username requis');
        if (!t.password && !t.privateKey) throw new ConnectorError('INVALID_TARGET', 'password ou privateKey requis');
      }
    }
  }

  function build(t) {
    const base = { timeout: requestTimeoutMs, connectionTimeout: connectTimeoutMs };
    if (t.connectionType === 'local-socket') return { transport: null, opts: { ...base, socketPath: t.socketPath }, streamOpts: { socketPath: t.socketPath } };
    if (t.connectionType === 'tcp-proxy') {
      const tls = t.tls?.enabled;
      const common = { host: t.host, port: t.port ?? (tls ? 2376 : 2375), protocol: tls ? 'https' : 'http', ...(tls ? { ca: t.tls.ca || undefined, cert: t.tls.cert || undefined, key: t.tls.key || undefined } : {}) };
      return { transport: null, opts: { ...base, ...common }, streamOpts: common };
    }
    const transport = createSshTransport(t, { connectTimeoutMs, log });
    const common = { host: 'localhost', port: 80, protocol: 'http', agent: transport.agent };
    return { transport, opts: { ...base, ...common }, streamOpts: common };
  }

  const dropEntry = (key, entry) => { clearTimeout(entry.idleTimer); entry.transport?.close(); if (pool.get(key) === entry) pool.delete(key); };
  function armIdle(key, entry) {
    clearTimeout(entry.idleTimer);
    if (entry.busy > 0) return;
    entry.idleTimer = setTimeout(() => dropEntry(key, entry), idleMs);
    entry.idleTimer.unref?.();
  }

  function acquire(t) {
    if (closed) throw new ConnectorError('CLOSED', 'connecteur Docker fermé');
    validate(t);
    const key = keyOf(t);
    let entry = pool.get(key);
    if (!entry) {
      if (pool.size >= maxClients) throw new ConnectorError('CONNECT', `pool Docker plein (${maxClients})`);
      const b = build(t);
      entry = { transport: b.transport, docker: dockerFactory(b.opts), streamDocker: dockerFactory(b.streamOpts), longDocker: null, longOpts: { ...b.streamOpts, timeout: longTimeoutMs }, busy: 0, idleTimer: null };
      pool.set(key, entry);
    }
    clearTimeout(entry.idleTimer);
    return { key, entry };
  }

  function client(target) {
    const { key, entry } = acquire(target);
    const use = async (fn, { docker = entry.docker } = {}) => {
      entry.busy++; clearTimeout(entry.idleTimer);
      try { return await fn(docker); } catch (e) { throw mapError(e); } finally { entry.busy--; armIdle(key, entry); }
    };
    const withSignal = (o = {}, signal) => (signal ? { ...o, abortSignal: signal } : o);

    /**
     * Opération dont la réponse peut tarder. `connectionTimeout` de dockerode court jusqu'à la RÉPONSE : ce client n'en a
     * pas. Le `ping` garde l'échec rapide d'un hôte injoignable ; notre minuterie borne aussi SSH, où le délai de socket
     * n'a pas d'effet.
     */
    const long = (fn) => use(async () => {
      await entry.docker.ping();
      entry.longDocker ??= dockerFactory(entry.longOpts);
      let timer;
      try {
        return await Promise.race([fn(entry.longDocker), new Promise((_, reject) => { timer = setTimeout(() => reject(new ConnectorError('TIMEOUT', 'délai dépassé')), longTimeoutMs); })]);
      } finally { clearTimeout(timer); }
    });

    const ctr = (id, d = entry.docker) => { assertId(id); return d.getContainer(id); };
    /** Action de cycle de vie : 304 (déjà dans l'état demandé) = succès sans effet. */
    const lifecycle = (name, run = use) => async (id, opts = {}) => run(async (d) => {
      try { await ctr(id, d)[name](opts); return { ok: true, notModified: false }; } catch (e) { if (e?.statusCode === 304) return { ok: true, notModified: true }; throw e; }
    });

    return {
      ping: () => use((d) => d.ping()).then(() => true),
      info: () => use((d) => d.info()),
      version: () => use((d) => d.version()),
      df: () => long((d) => d.df()),
      listContainers: (o = {}) => use((d) => d.listContainers({ all: true, ...o })),
      inspect: (id) => use(() => ctr(id).inspect()),
      stats: (id, { signal } = {}) => use(() => ctr(id).stats(withSignal({ stream: false }, signal))),
      start: lifecycle('start'), stop: lifecycle('stop', long), restart: lifecycle('restart', long), pause: lifecycle('pause'), unpause: lifecycle('unpause'),
      rename: (id, name) => use(() => ctr(id).rename({ name: assertId(name) })).then(() => ({ ok: true })),
      remove: (id, { force = false, removeVolumes = false } = {}) => long((d) => ctr(id, d).remove({ force: !!force, v: !!removeVolumes })).then(() => ({ ok: true })),
      listImages: (o = {}) => use((d) => d.listImages({ all: false, ...o })),
      removeImage: (id, { force = false } = {}) => long((d) => d.getImage(assertImage(id)).remove({ force: !!force })),
      listVolumes: () => use((d) => d.listVolumes()),
      /** Supprime un volume nommé ; Docker refuse (409) s'il est utilisé par un conteneur et `force` n'y change rien. */
      removeVolume: (name, { force = false } = {}) => long((d) => d.getVolume(assertId(name)).remove({ force: !!force })),
      listNetworks: () => use((d) => d.listNetworks()),
      /** `olderThanHours` : ne supprime que les images construites avant ce délai (filtre Docker `until`). */
      pruneImages: ({ all = false, olderThanHours = 0 } = {}) => long((d) => d.pruneImages({ filters: {
        dangling: [all ? 'false' : 'true'], ...(Number.isInteger(olderThanHours) && olderThanHours > 0 ? { until: [`${olderThanHours}h`] } : {}),
      } })),
      pruneVolumes: () => long((d) => d.pruneVolumes()),
      pruneNetworks: () => long((d) => d.pruneNetworks()),

      // ── Déploiement (génériques : la validation métier reste dans le module) ──
      inspectImage: (ref) => use((d) => d.getImage(assertImage(ref)).inspect()),
      /** Télécharge une image ; onProgress({ id, status, current, total }) par événement de couche. */
      pullImage: (ref, { onProgress = () => {}, signal } = {}) => use((d) => new Promise((resolve, reject) => {
        assertImage(ref);
        d.pull(ref, signal ? { abortSignal: signal } : {}, (err, stream) => {
          if (err) return reject(err);
          d.modem.followProgress(stream, (e) => (e ? reject(e) : resolve({ ok: true })), (ev) => {
            if (ev?.error) return;
            try { onProgress({ id: ev.id ?? null, status: String(ev.status ?? ''), current: ev.progressDetail?.current ?? null, total: ev.progressDetail?.total ?? null }); } catch { /* rappel défaillant */ }
          });
        });
      })),
      /**
       * Construit une image depuis un dépôt git que LE DÉMON clone lui-même (`remote` = URL https `….git#<tag>`), sans contexte transmis.
       * onProgress(texte) par ligne de sortie ; échec du build = erreur `BUILD`. Pas de repli sur un contexte local.
       */
      buildImage: ({ remote, tag, onProgress = () => {}, signal } = {}) => use((d) => new Promise((resolve, reject) => {
        assertImage(tag);
        if (!/^https:\/\/[A-Za-z0-9.\-_/]{1,200}\.git#[A-Za-z0-9._\-/]{1,100}$/.test(String(remote ?? ''))) return reject(new ConnectorError('INVALID_TARGET', 'dépôt de build invalide'));
        d.buildImage(null, { remote, t: tag, rm: true, abortSignal: signal }, (err, stream) => {
          if (err) return reject(err);
          // docker-modem n'applique abortSignal qu'à l'envoi de la requête, pas à la réponse en flux : on coupe nous-mêmes.
          const stop = () => stream.destroy(new Error('BUILD_TIMEOUT'));
          const timer = setTimeout(stop, buildMaxMs); // jamais `unref` : la promesse du build en dépend
          signal?.addEventListener?.('abort', stop, { once: true });
          d.modem.followProgress(stream, (e, out) => {
            clearTimeout(timer); signal?.removeEventListener?.('abort', stop);
            const failed = (out ?? []).find((o) => o?.error);
            return e || failed ? reject(new ConnectorError('BUILD', `construction de l'image échouée${e ? ` (${String(e.code ?? e.message ?? 'erreur').slice(0, 80)})` : ''}`)) : resolve({ ok: true });
          }, (ev) => { if (ev?.stream) { try { onProgress(String(ev.stream).trim().slice(0, 200)); } catch { /* rappel défaillant */ } } });
        });
      }), { docker: entry.streamDocker }), // client SANS délai d'inactivité : une étape de build (chown -R, npm ci) peut rester muette plus de 30 s
      /**
       * Écrit des fichiers à plat dans un dossier d'un conteneur (créé ou démarré) : volumes compris. Pas de traversée ni de
       * sous-dossier ; contenu borné (voir `tar.js`). Moyen privilégié d'écrire une configuration.
       */
      putArchive: (id, { path, files }) => use(async () => {
        if (typeof path !== 'string' || !/^\/[A-Za-z0-9._/-]{0,200}$/.test(path) || path.split('/').includes('..')) throw new ConnectorError('INVALID_TARGET', 'chemin invalide');
        let archive;
        try { archive = tarFiles(files); } catch (e) { throw new ConnectorError('INVALID_TARGET', e.message); }
        await ctr(id).putArchive(archive, { path });
        return { ok: true };
      }),
      /**
       * Exécute `cmd` (argv, sans shell implicite) dans un conteneur et attend sa fin. → { code, stdout, stderr }.
       * Avec `stdin`, la commande est précédée de `head -c <taille>` (bash requis dans l'image) : pas de fermeture à moitié
       * du flux, non fiable en TLS et SSH. Au délai, le flux est coupé mais le processus du conteneur n'est pas tué :
       * l'appelant borne ses commandes longues avec `timeout`.
       */
      exec: (id, { cmd, stdin, user, timeoutMs = 30_000, onData, maxBytes = maxLogBytes } = {}) => use(async () => {
        assertId(id);
        if (!Array.isArray(cmd) || !cmd.length || cmd.length > 20 || cmd.some((c) => typeof c !== 'string' || c.includes('\0'))) throw new ConnectorError('INVALID_TARGET', 'commande invalide');
        if (user !== undefined && !/^[a-z_][a-z0-9_-]{0,31}$/.test(user)) throw new ConnectorError('INVALID_TARGET', 'utilisateur invalide');
        const input = stdin === undefined ? null : Buffer.from(stdin);
        const argv = input ? ['bash', '-c', 'head -c "$1" | { shift; "$@"; }', 'ol-exec', String(input.length), ...cmd] : cmd;
        const run = await entry.streamDocker.getContainer(id).exec({ Cmd: argv, AttachStdin: !!input, AttachStdout: true, AttachStderr: true, Tty: false, ...(user ? { User: user } : {}) });
        const stream = await run.start({ hijack: true, stdin: !!input });
        const out = { stdout: [], stderr: [] }; let bytes = 0;
        const demux = createDemuxer((s, b) => {
          try { onData?.(b.toString('utf8'), s); } catch { /* rappel défaillant */ }
          if (bytes < maxBytes) { out[s].push(b.subarray(0, maxBytes - bytes)); bytes += b.length; }
        });
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => { reject(new ConnectorError('TIMEOUT', 'délai dépassé')); stream.destroy(); }, timeoutMs);
          const done = (err) => { clearTimeout(timer); if (err) reject(err); else resolve(); };
          stream.on('data', demux);
          stream.once('end', () => done());
          stream.once('close', () => done());
          stream.on('error', done); // `on` et non `once` : une seconde erreur sans auditeur arrêterait le processus
          if (input?.length) stream.write(input);
        });
        const info = await run.inspect();
        stream.destroy();
        return { code: info.ExitCode ?? 1, stdout: Buffer.concat(out.stdout).toString('utf8'), stderr: Buffer.concat(out.stderr).toString('utf8') };
      }),
      createContainer: (spec) => use(async (d) => { const c = await d.createContainer(spec); return { id: c.id }; }),
      createNetwork: (spec) => use(async (d) => { const n = await d.createNetwork(spec); return { id: n.id }; }),
      createVolume: (spec) => use((d) => d.createVolume(spec)),
      connectNetwork: (network, id, config = {}) => use((d) => d.getNetwork(assertId(network)).connect({ Container: assertId(id), EndpointConfig: config })).then(() => ({ ok: true })),
      removeNetwork: (id) => use((d) => d.getNetwork(assertId(id)).remove()).then(() => ({ ok: true })),

      // ── Swarm (génériques : la validation métier reste dans le module). `spec` = corps JSON de l'API Engine. ──
      swarmInspect: () => use((d) => d.swarmInspect()),
      swarmInit: (spec) => use((d) => d.swarmInit(spec)), // → ID du nœud
      swarmJoin: (spec) => use((d) => d.swarmJoin(spec)).then(() => ({ ok: true })),
      swarmLeave: ({ force = false } = {}) => use((d) => d.swarmLeave({ force: !!force })).then(() => ({ ok: true })),
      swarmUpdate: ({ version, spec, rotateWorkerToken = false, rotateManagerToken = false }) =>
        use((d) => d.swarmUpdate({ _query: { version: Number(version), rotateWorkerToken: !!rotateWorkerToken, rotateManagerToken: !!rotateManagerToken }, _body: spec })).then(() => ({ ok: true })),
      listNodes: () => use((d) => d.listNodes()),
      inspectNode: (id) => use((d) => d.getNode(assertId(id)).inspect()),
      updateNode: (id, version, spec) => use((d) => d.getNode(assertId(id)).update({ _query: { version: Number(version) }, _body: spec })).then(() => ({ ok: true })),
      removeNode: (id, { force = false } = {}) => use((d) => d.getNode(assertId(id)).remove({ force: !!force })).then(() => ({ ok: true })),
      listServices: () => use((d) => d.listServices({ status: true })),
      inspectService: (id) => use((d) => d.getService(assertId(id)).inspect()),
      createService: (spec) => use(async (d) => { const s = await d.createService(spec); return { id: s.id ?? s.ID ?? null, warnings: s.Warnings ?? [] }; }),
      updateService: (id, version, spec, { rollback = false } = {}) =>
        use((d) => d.getService(assertId(id)).update({ _query: { version: Number(version), ...(rollback ? { rollback: 'previous' } : {}) }, _body: spec })),
      removeService: (id) => use((d) => d.getService(assertId(id)).remove()).then(() => ({ ok: true })),
      listTasks: ({ service, node } = {}) => use((d) => d.listTasks({ filters: { ...(service ? { service: [assertId(service)] } : {}), ...(node ? { node: [assertId(node)] } : {}) } })),
      /** Logs d'un service (sans suivi), même forme que `logs`. */
      serviceLogs: (id, { tail = 200, timestamps = true } = {}) => use(async (d) => {
        const raw = await d.getService(assertId(id)).logs({ follow: false, stdout: true, stderr: true, tail: Math.max(1, Math.min(Number(tail) || 200, 10_000)), timestamps: !!timestamps });
        const lines = []; let bytes = 0; let truncated = false;
        const add = (stream, text) => { if (bytes > maxLogBytes) { truncated = true; return; } bytes += text.length; lines.push({ stream, text }); };
        const split = { stdout: lineSplitter((l) => add('stdout', l)), stderr: lineSplitter((l) => add('stderr', l)) };
        createDemuxer((s, b) => split[s].push(b.toString('utf8')))(Buffer.isBuffer(raw) ? raw : Buffer.from(raw ?? ''));
        split.stdout.flush(); split.stderr.flush();
        return { lines, truncated };
      }),
      listSecrets: () => use((d) => d.listSecrets()),
      createSecret: (spec) => use(async (d) => { const s = await d.createSecret(spec); return { id: s.id ?? null }; }),
      removeSecret: (id) => use((d) => d.getSecret(assertId(id)).remove()).then(() => ({ ok: true })),
      listConfigs: () => use((d) => d.listConfigs()),
      createConfig: (spec) => use(async (d) => { const s = await d.createConfig(spec); return { id: s.id ?? null }; }),
      removeConfig: (id) => use((d) => d.getConfig(assertId(id)).remove()).then(() => ({ ok: true })),

      /**
       * Dernières lignes de logs (sans suivi). → { lines: [{ stream, text }], truncated }
       * `tail` borné par l'appelant ; sortie plafonnée à maxLogBytes.
       */
      logs: (id, { tail = 200, timestamps = true, since, signal } = {}) => use(async () => {
        const c = ctr(id);
        const tty = !!(await c.inspect()).Config?.Tty;
        const raw = await c.logs(withSignal({ follow: false, stdout: true, stderr: true, tail: Math.max(1, Math.min(Number(tail) || 200, 10_000)), timestamps: !!timestamps, ...(since ? { since } : {}) }, signal));
        const lines = []; let bytes = 0; let truncated = false;
        const add = (stream, text) => { if (bytes > maxLogBytes) { truncated = true; return; } bytes += text.length; lines.push({ stream, text }); };
        const split = { stdout: lineSplitter((l) => add('stdout', l)), stderr: lineSplitter((l) => add('stderr', l)) };
        const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw ?? '');
        if (tty) split.stdout.push(buf.toString('utf8'));
        else createDemuxer((s, b) => split[s].push(b.toString('utf8')))(buf);
        split.stdout.flush(); split.stderr.flush();
        return { lines, truncated };
      }),

      /**
       * Suivi en direct (Tail -f). onLines([{ stream, text }]) reçoit des lots (≤ 100 ms) ; onEnd(raison) est appelé une fois.
       * Retourne { close() }. Utilise un client sans timeout d'inactivité.
       */
      async followLogs(id, { tail = 100, timestamps = true, onLines, onEnd = () => {} } = {}) {
        if (follows >= maxFollow) throw new ConnectorError('CONNECT', 'trop de flux de logs');
        entry.busy++; clearTimeout(entry.idleTimer); follows++;
        let released = false; let ended = false; let stream = null; let timer = null; let pending = [];
        const release = () => { if (released) return; released = true; follows--; entry.busy--; armIdle(key, entry); };
        const flush = () => { timer = null; if (!pending.length) return; const batch = pending; pending = []; try { onLines(batch); } catch { /* rappel défaillant */ } };
        const finish = (reason) => { if (ended) return; ended = true; clearTimeout(timer); flush(); release(); try { onEnd(reason); } catch { /* idem */ } };
        try {
          const c = entry.streamDocker.getContainer(assertId(id));
          const tty = !!(await c.inspect()).Config?.Tty;
          const ac = new AbortController();
          stream = await c.logs({ follow: true, stdout: true, stderr: true, tail: Math.max(0, Math.min(Number(tail) || 0, 5000)), timestamps: !!timestamps, abortSignal: ac.signal });
          const emit = (s) => (l) => { pending.push({ stream: s, text: l }); if (pending.length >= 200) { clearTimeout(timer); flush(); } else timer ??= setTimeout(flush, 100); };
          const split = { stdout: lineSplitter(emit('stdout')), stderr: lineSplitter(emit('stderr')) };
          const demux = tty ? (b) => split.stdout.push(b.toString('utf8')) : createDemuxer((s, b) => split[s].push(b.toString('utf8')));
          stream.on('data', (b) => demux(b));
          stream.on('end', () => { split.stdout.flush(); split.stderr.flush(); finish('ended'); });
          stream.on('close', () => finish('closed'));
          stream.on('error', () => finish('error'));
          return { close() { try { ac.abort(); } catch { /* idem */ } try { stream.destroy(); } catch { /* idem */ } finish('closed-local'); } };
        } catch (e) { release(); throw mapError(e); }
      },
    };
  }

  /** Empreinte SHA-256 de la clé d'hôte SSH, sans s'authentifier — pour l'épingler en configuration. */
  function hostKey(target) {
    assertHost(target?.host); assertPort(target?.port, 22);
    return new Promise((resolve, reject) => {
      const { Client } = loadSsh2();
      const c = new Client(); let seen = null;
      c.on('error', () => (seen ? resolve(seen) : reject(new ConnectorError('CONNECT', 'connexion impossible'))));
      c.on('close', () => (seen ? resolve(seen) : reject(new ConnectorError('CONNECT', 'connexion fermée'))));
      c.connect({ host: target.host, port: target.port ?? 22, username: 'probe', password: 'probe', readyTimeout: connectTimeoutMs, hostHash: 'sha256',
        hostVerifier: (h) => { seen = { sha256Hex: h, sha256: `SHA256:${Buffer.from(h, 'hex').toString('base64').replace(/=+$/, '')}` }; return false; } });
    });
  }

  return {
    client, hostKey,
    stats: () => ({ clients: pool.size, follows }),
    async close() {
      closed = true;
      for (const [k, e] of [...pool]) dropEntry(k, e);
    },
  };
}
