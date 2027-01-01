import { createHash } from 'node:crypto';
import { lazyDriver } from './lazy.js';
import { ConnectorError, assertHost, assertPort, redact } from './errors.js';

const ssh2 = lazyDriver('ssh2', () => import('ssh2'));
const sha = (s) => createHash('sha256').update(s).digest('hex');

/** Quote un argument pour un shell POSIX : à utiliser pour toute valeur variable insérée dans une commande. */
export const shellQuote = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;

/** Normalise une empreinte "SHA256:base64" ou hexadécimale en hexadécimal minuscule. */
export function normalizeFingerprint(fp) {
  const s = String(fp).trim();
  if (/^SHA256:/i.test(s)) return Buffer.from(s.slice(7), 'base64').toString('hex');
  return s.replaceAll(':', '').toLowerCase();
}

/**
 * Connecteur SSH : une connexion poolée par cible (host/port/user/identifiants), réutilisée entre appels,
 * fermée après `idleMs` d'inactivité, `maxChannels` commandes simultanées par connexion.
 * target : { host, port=22, username, password | privateKey[, passphrase], hostKeySha256?, connectTimeoutMs? }
 * Sans `hostKeySha256` la clé d'hôte n'est PAS vérifiée (un avertissement est journalisé) : épinglez-la
 * (voir hostKey()).
 */
export function createSshConnector({ idleMs = 300_000, connectTimeoutMs = 10_000, maxConnections = 100, maxChannels = 5, channelWaitMs = 60_000, maxOutputBytes = 1024 * 1024, log = { warn() {} } } = {}) {
  const pool = new Map();
  const dedicatedEntries = new Set();
  let closed = false;

  const keyOf = (t) => sha(JSON.stringify([t.host, t.port ?? 22, t.username, t.password ? sha(t.password) : null, t.privateKey ? sha(t.privateKey) : null, t.hostKeySha256 ?? null]));

  function validate(t) {
    if (!t || typeof t !== 'object') throw new ConnectorError('INVALID_TARGET', 'cible requise');
    assertHost(t.host); assertPort(t.port, 22);
    if (typeof t.username !== 'string' || !t.username) throw new ConnectorError('INVALID_TARGET', 'username requis');
    if (!t.password && !t.privateKey) throw new ConnectorError('INVALID_TARGET', 'password ou privateKey requis');
  }

  function connectOptions(t, verifier) {
    return {
      host: t.host, port: t.port ?? 22, username: t.username,
      ...(t.password ? { password: t.password } : {}),
      ...(t.privateKey ? { privateKey: t.privateKey, passphrase: t.passphrase } : {}),
      readyTimeout: t.connectTimeoutMs ?? connectTimeoutMs, keepaliveInterval: 15_000, keepaliveCountMax: 3,
      hostHash: 'sha256', hostVerifier: verifier,
      tryKeyboard: false,
    };
  }

  function open(t, key, Client) {
    const client = new Client();
    const entry = { client, channels: 0, waiters: [], idleTimer: null, dead: false, ready: null };
    const pin = t.hostKeySha256 ? normalizeFingerprint(t.hostKeySha256) : null;
    if (!pin) log.warn({ host: t.host }, 'SSH : clé d\'hôte non épinglée (hostKeySha256 absent)');
    let hostMismatch = false;

    entry.ready = new Promise((resolve, reject) => {
      client.once('ready', () => resolve(entry));
      client.once('close', () => reject(new ConnectorError('CONNECT', 'connexion SSH fermée'))); // fermée avant 'ready' sans erreur (connecteur arrêté)
      client.once('error', (e) => {
        entry.dead = true;
        if (pool.get(key) === entry) pool.delete(key); // sinon une connexion morte occuperait le pool jusqu'à un éventuel 'close'
        if (hostMismatch) return reject(new ConnectorError('HOST_KEY', 'empreinte de clé d\'hôte différente de celle épinglée', { cause: e }));
        const auth = /authentication|All configured authentication methods failed/i.test(e.message);
        const timeout = /timed out|Timed out/i.test(e.message);
        reject(new ConnectorError(auth ? 'AUTH' : timeout ? 'TIMEOUT' : 'CONNECT', redact(e.message), { cause: e }));
      });
    });
    entry.ready.catch(() => {});
    client.on('close', () => {
      entry.dead = true; clearTimeout(entry.idleTimer); if (pool.get(key) === entry) pool.delete(key);
      for (const wake of entry.waiters.splice(0)) wake(new ConnectorError('CONNECT', 'connexion SSH fermée'));
    });
    client.on('error', () => { entry.dead = true; if (pool.get(key) === entry) pool.delete(key); }); // erreurs tardives (keepalive) : recréée au prochain appel

    client.connect(connectOptions(t, (hash) => {
      if (!pin) return true;
      const ok = hash.toLowerCase() === pin;
      if (!ok) hostMismatch = true;
      return ok;
    }));
    return entry;
  }

  async function acquire(t) {
    if (closed) throw new ConnectorError('CLOSED', 'connecteur SSH fermé');
    validate(t);
    const key = keyOf(t);
    let entry = pool.get(key);
    if (!entry || entry.dead) {
      if (pool.size >= maxConnections) throw new ConnectorError('CONNECT', `pool SSH plein (${maxConnections})`);
      const { Client } = await ssh2();
      if (closed) throw new ConnectorError('CLOSED', 'connecteur SSH fermé');
      entry = pool.get(key);
      if (!entry || entry.dead) { entry = open(t, key, Client); pool.set(key, entry); }
    }
    clearTimeout(entry.idleTimer);
    await entry.ready; // lève si la connexion échoue (et l'entrée morte est retirée au 'close')
    if (entry.dead) { pool.delete(key); return acquire(t); }
    // Place libre : on la prend. Sinon on attend qu'un canal nous la TRANSFÈRE (release ne la libère pas),
    // ce qui empêche un nouvel appelant de s'intercaler et de dépasser maxChannels.
    if (entry.channels < maxChannels) entry.channels++;
    else {
      await new Promise((resolve, reject) => {
        let timer;
        const wake = (err) => { clearTimeout(timer); if (err) reject(err); else resolve(); };
        timer = setTimeout(() => {
          const i = entry.waiters.indexOf(wake);
          if (i >= 0) entry.waiters.splice(i, 1);
          reject(new ConnectorError('TIMEOUT', 'aucun canal SSH libéré à temps'));
        }, channelWaitMs);
        timer.unref?.();
        entry.waiters.push(wake);
      });
      if (entry.dead) return acquire(t); // la connexion est morte entre-temps : nouvelle connexion
    }
    return entry;
  }

  function release(entry) {
    const next = entry.waiters.shift();
    if (next) return next(); // transfert direct de la place
    entry.channels--;
    if (entry.channels === 0 && !entry.dead) {
      entry.idleTimer = setTimeout(() => entry.client.end(), idleMs);
      entry.idleTimer.unref?.();
    }
  }

  /** Connexion propre à un seul shell, hors pool : fermée avec lui (équipements qui n'acceptent pas un second canal). */
  async function openDedicated(t) {
    if (closed) throw new ConnectorError('CLOSED', 'connecteur SSH fermé');
    validate(t);
    if (pool.size + dedicatedEntries.size >= maxConnections) throw new ConnectorError('CONNECT', `pool SSH plein (${maxConnections})`);
    const { Client } = await ssh2();
    const entry = open(t, Symbol('dedicated'), Client);
    dedicatedEntries.add(entry);
    try { await entry.ready; } catch (e) { endDedicated(entry); throw e; }
    return entry;
  }

  function endDedicated(entry) {
    dedicatedEntries.delete(entry);
    entry.client.end();
  }

  /** Exécute une commande. Un code de sortie non nul n'est PAS une erreur (voir result.code). */
  async function exec(target, command, { timeoutMs = 30_000, stdin, maxBytes = maxOutputBytes, onData } = {}) {
    if (typeof command !== 'string' || !command.trim()) throw new ConnectorError('INVALID_TARGET', 'commande requise');
    const entry = await acquire(target);
    try {
      return await new Promise((resolve, reject) => {
        let channel = null; let done = false;
        const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); fn(v); };
        // Le délai couvre aussi l'ouverture du canal : sur une connexion qui se ferme, ssh2 peut ne jamais rappeler.
        const timer = setTimeout(() => {
          channel?.close(); channel?.destroy();
          finish(reject, new ConnectorError('TIMEOUT', `commande interrompue après ${timeoutMs} ms`));
        }, timeoutMs);
        entry.client.exec(command, (err, stream) => {
          if (err) return finish(reject, new ConnectorError('PROTOCOL', redact(err.message), { cause: err }));
          if (done) { stream.close(); return; } // délai déjà dépassé pendant l'ouverture
          channel = stream;
          let stdout = ''; let stderr = ''; let truncated = false;
          const add = (cur, chunk) => {
            if (cur.length + chunk.length > maxBytes) { truncated = true; return cur + chunk.toString('utf8', 0, Math.max(0, maxBytes - cur.length)); }
            return cur + chunk.toString('utf8');
          };
          // onData(texte, 'stdout'|'stderr') : flux en direct (jamais bloquant ; une exception du rappel est ignorée).
          const tap = (c, which) => { if (onData) { try { onData(c.toString('utf8'), which); } catch { /* rappel défaillant */ } } };
          stream.on('data', (c) => { tap(c, 'stdout'); stdout = add(stdout, c); });
          stream.stderr.on('data', (c) => { tap(c, 'stderr'); stderr = add(stderr, c); });
          stream.on('close', (code, signal) => finish(resolve, { code: code ?? null, signal: signal ?? null, stdout, stderr, truncated }));
          stream.on('error', (e) => finish(reject, new ConnectorError('PROTOCOL', redact(e.message), { cause: e })));
          if (stdin !== undefined) stream.end(stdin);
        });
      });
    } finally {
      release(entry);
    }
  }

  /**
   * Shell interactif (PTY) pour les équipements sans canal « exec » (Cisco SB, Omada…) ou à modes (enable).
   * Retourne { write, writeln, expect(pattern, { timeoutMs }), close } — même API que telnet.open().
   * Le canal occupe une place du pool jusqu'à close(). Un seul expect() à la fois.
   */
  async function shell(target, { term = 'vt100', cols = 200, rows = 50, maxBufferBytes = maxOutputBytes, dedicated = false } = {}) {
    const entry = dedicated ? await openDedicated(target) : await acquire(target);
    const free = dedicated ? () => endDedicated(entry) : () => release(entry);
    let stream;
    try {
      stream = await new Promise((resolve, reject) => {
        entry.client.shell({ term, cols, rows }, (err, st) => (err ? reject(new ConnectorError('PROTOCOL', redact(err.message), { cause: err })) : resolve(st)));
      });
    } catch (e) { free(); throw e; }

    let buffer = ''; let closedErr = null; let waiter = null; let released = false;
    const done = () => { if (!released) { released = true; free(); } };
    const asRe = (p) => (p instanceof RegExp ? p : new RegExp(String(p).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    const check = () => {
      if (!waiter) return;
      const m = waiter.re.exec(buffer);
      if (m) {
        const end = m.index + m[0].length;
        const output = buffer.slice(0, end);
        buffer = buffer.slice(end);
        const w = waiter; waiter = null; clearTimeout(w.timer);
        w.resolve({ output, before: output.slice(0, output.length - m[0].length), match: m[0] });
      } else if (closedErr) {
        const w = waiter; waiter = null; clearTimeout(w.timer); w.reject(closedErr);
      }
    };
    stream.on('data', (c) => {
      // Séquences d'échappement ANSI/VT, BEL et NUL retirés : ils suivent parfois le prompt et empêcheraient de le reconnaître en fin de tampon.
      buffer += c.toString('utf8').replace(/\x1b(?:\[[0-9;?]*[ -/]*[@-~]|[()][0-9A-B]|[=>78MDEHc])/g, '').replace(/[\x00\x07]/g, '');
      if (buffer.length > maxBufferBytes) { closedErr = new ConnectorError('TOO_LARGE', 'tampon shell SSH dépassé'); stream.close(); }
      check();
    });
    stream.on('close', () => { closedErr ??= new ConnectorError('CLOSED', 'shell SSH fermé par le pair'); done(); check(); });
    stream.on('error', (e) => { closedErr ??= new ConnectorError('CLOSED', redact(e.message), { cause: e }); check(); });

    return {
      write: (s) => stream.write(String(s)),
      writeln: (s) => stream.write(`${s}\r`),
      expect(pattern, { timeoutMs = 10_000 } = {}) {
        if (waiter) throw new ConnectorError('PROTOCOL', 'expect() déjà en attente');
        return new Promise((res, rej) => {
          const re = asRe(pattern);
          waiter = { re, resolve: res, reject: rej, timer: setTimeout(() => { waiter = null; rej(new ConnectorError('TIMEOUT', `SSH : motif non reçu en ${timeoutMs} ms`)); }, timeoutMs) };
          if (closedErr && !re.test(buffer)) { clearTimeout(waiter.timer); waiter = null; return rej(closedErr); }
          check();
        });
      },
      close() { try { stream.close(); } catch { /* déjà fermé */ } stream.destroy(); done(); },
    };
  }

  /**
   * Terminal interactif brut (PTY) pour un client xterm : flux d'octets non filtré (ANSI conservés), redimensionnable.
   * Retourne { write, resize(cols, rows), close }. `onData(Buffer)` reçoit stdout+stderr ; `onClose(raison)` est appelé une fois.
   * Le canal occupe une place du pool jusqu'à close() / fermeture distante.
   */
  async function pty(target, { term = 'xterm-256color', cols = 80, rows = 24, onData = () => {}, onClose = () => {} } = {}) {
    const clamp = (n, lo, hi, d) => (Number.isInteger(n) ? Math.min(hi, Math.max(lo, n)) : d);
    cols = clamp(cols, 10, 500, 80); rows = clamp(rows, 2, 200, 24);
    const entry = await acquire(target);
    let stream;
    try {
      stream = await new Promise((resolve, reject) => {
        entry.client.shell({ term: String(term).slice(0, 32), cols, rows }, (err, st) => (err ? reject(new ConnectorError('PROTOCOL', redact(err.message), { cause: err })) : resolve(st)));
      });
    } catch (e) { release(entry); throw e; }

    let ended = false;
    const finish = (reason) => {
      if (ended) return;
      ended = true; release(entry);
      try { onClose(reason); } catch { /* rappel défaillant */ }
    };
    const emit = (c) => { try { onData(c); } catch { /* rappel défaillant : ne jamais casser le flux */ } };
    stream.on('data', emit);
    stream.stderr?.on('data', emit);
    stream.on('close', () => finish('closed'));
    stream.on('error', () => finish('error'));

    return {
      write: (d) => { if (!ended) stream.write(d); },
      resize(c, r) { if (!ended) stream.setWindow(clamp(r, 2, 200, rows), clamp(c, 10, 500, cols), 0, 0); },
      close() { if (ended) return; try { stream.close(); } catch { /* déjà fermé */ } stream.destroy(); finish('closed-local'); },
    };
  }

  /** Récupère l'empreinte SHA-256 (hex) de la clé d'hôte, sans s'authentifier — pour l'épingler en configuration. */
  async function hostKey(target) {
    assertHost(target?.host); assertPort(target?.port, 22);
    const { Client } = await ssh2();
    return new Promise((resolve, reject) => {
      const c = new Client();
      let seen = null;
      c.on('error', () => (seen ? resolve(seen) : reject(new ConnectorError('CONNECT', 'connexion impossible'))));
      c.on('close', () => (seen ? resolve(seen) : reject(new ConnectorError('CONNECT', 'connexion fermée'))));
      c.connect({
        host: target.host, port: target.port ?? 22, username: 'probe', password: 'probe', readyTimeout: connectTimeoutMs,
        hostHash: 'sha256',
        hostVerifier: (h) => { seen = { sha256Hex: h, sha256: `SHA256:${Buffer.from(h, 'hex').toString('base64').replace(/=+$/, '')}` }; return false; },
      });
    });
  }

  return {
    exec, shell, pty, hostKey, shellQuote,
    stats: () => {
      let channels = 0; let waiting = 0;
      for (const e of pool.values()) { channels += e.channels; waiting += e.waiters.length; }
      return { connections: pool.size, channels, waiting };
    },
    async close() {
      closed = true;
      for (const e of pool.values()) {
        clearTimeout(e.idleTimer);
        for (const wake of e.waiters.splice(0)) wake(new ConnectorError('CLOSED', 'connecteur SSH fermé')); // avant qu'un canal libéré ne les relance
        e.client.end();
      }
      pool.clear();
      for (const e of dedicatedEntries) endDedicated(e);
    },
  };
}
