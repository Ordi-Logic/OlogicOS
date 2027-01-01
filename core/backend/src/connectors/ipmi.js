import { execFile } from 'node:child_process';
import { ConnectorError, assertHost, assertPort, redact } from './errors.js';

const SUBCOMMANDS = new Set(['sdr', 'sensor', 'chassis', 'sel', 'mc', 'fru', 'dcmi', 'raw']);
const ARG = /^[A-Za-z0-9][A-Za-z0-9_.:=-]{0,63}$/; // jamais de tiret initial, d'espace ni de métacaractère
const HEX = /^0x[0-9a-f]{2}$/i;
const USER = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,63}$/;

/**
 * Connecteur IPMI over LAN (RMCP+) : enveloppe `ipmitool` sans shell.
 * - Le mot de passe ne transite QUE par la variable d'environnement IPMI_PASSWORD (`-E`) d'un
 *   environnement minimal : jamais dans argv (visible via `ps`), jamais journalisé.
 * - Sous-commandes en liste blanche ; `raw` exige `allowRaw: true` et des octets `0xNN`.
 * - Une seule commande à la fois par hôte (les BMC supportent peu de sessions).
 * target : { host, port=623, username, password, cipherSuite=3 }
 */
export function createIpmiConnector({ bin = process.env.IPMITOOL_BIN || 'ipmitool', defaultTimeoutMs = 15_000, defaultMaxBytes = 1024 * 1024, maxQueued = 32 } = {}) {
  const queues = new Map(); // host:port → dernière promesse de la file
  const depth = new Map(); // commandes en cours ou en attente par BMC
  const children = new Set();
  let closed = false;

  function validate(target, argv, { allowRaw }) {
    if (!target || typeof target !== 'object') throw new ConnectorError('INVALID_TARGET', 'cible requise');
    assertHost(target.host);
    assertPort(target.port, 623);
    if (typeof target.username !== 'string' || !USER.test(target.username)) throw new ConnectorError('INVALID_TARGET', 'username invalide');
    if (typeof target.password !== 'string' || !target.password || /[\0\r\n]/.test(target.password)) throw new ConnectorError('INVALID_TARGET', 'password requis');
    const cs = target.cipherSuite ?? 3;
    if (!Number.isInteger(cs) || cs < 0 || cs > 19) throw new ConnectorError('INVALID_TARGET', 'cipherSuite invalide');
    if (!Array.isArray(argv) || !argv.length || argv.some((a) => typeof a !== 'string')) throw new ConnectorError('INVALID_TARGET', 'commande invalide');
    if (!SUBCOMMANDS.has(argv[0])) throw new ConnectorError('INVALID_TARGET', 'sous-commande IPMI non autorisée');
    if (argv[0] === 'raw') {
      if (!allowRaw) throw new ConnectorError('INVALID_TARGET', 'commande raw non autorisée');
      if (argv.length < 3 || argv.length > 24 || !argv.slice(1).every((b) => HEX.test(b))) throw new ConnectorError('INVALID_TARGET', 'octets raw invalides (0xNN)');
    } else if (!argv.every((a) => ARG.test(a))) throw new ConnectorError('INVALID_TARGET', 'argument IPMI invalide');
    return cs;
  }

  function run(target, argv, cs, timeoutMs, maxBytes) {
    const args = ['-I', 'lanplus', '-H', target.host, '-p', String(target.port ?? 623), '-U', target.username, '-C', String(cs), '-N', '3', '-R', '1', '-E', ...argv];
    return new Promise((resolve, reject) => {
      if (closed) return reject(new ConnectorError('CLOSED', 'connecteur fermé')); // commande restée en file
      const child = execFile(bin, args, {
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin', IPMI_PASSWORD: target.password, LC_ALL: 'C' },
        timeout: timeoutMs, maxBuffer: maxBytes, windowsHide: true, encoding: 'utf8',
      }, (err, stdout, stderr) => {
        children.delete(child);
        if (closed && err) return reject(new ConnectorError('CLOSED', 'connecteur fermé'));
        const clean = (s) => redact(String(s ?? '').replaceAll(target.password, '***'));
        if (!err) return resolve({ code: 0, stdout: clean(stdout), stderr: clean(stderr), truncated: false });
        if (err.code === 'ENOENT') return reject(new ConnectorError('IPMI_ERROR', 'ipmitool introuvable'));
        if (err.killed || err.signal === 'SIGTERM') return reject(new ConnectorError('TIMEOUT', `délai dépassé (${timeoutMs} ms)`));
        if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return reject(new ConnectorError('TOO_LARGE', `sortie > ${maxBytes} octets`));
        const text = clean(stderr || err.message);
        if (/unauthorized name|password invalid|insufficient privilege|rakp 2 hmac|invalid user name/i.test(text)) return reject(new ConnectorError('AUTH', 'IPMI : authentification refusée'));
        if (/unable to establish|timeout|no response|connection refused|network is unreachable|get (?:device|channel) /i.test(text)) return reject(new ConnectorError('CONNECT', 'IPMI : BMC injoignable'));
        // Code retour ≠ 0 : un résultat, comme ssh.exec (le module décide).
        resolve({ code: typeof err.code === 'number' ? err.code : 1, stdout: clean(stdout), stderr: text.slice(0, 500), truncated: false });
      });
      children.add(child);
      child.stdin?.end();
    });
  }

  return {
    /** exec(target, ['sdr','elist'], { timeoutMs, maxBytes, allowRaw }) → { code, stdout, stderr, truncated } */
    async exec(target, argv, { timeoutMs = defaultTimeoutMs, maxBytes = defaultMaxBytes, allowRaw = false } = {}) {
      if (closed) throw new ConnectorError('CLOSED', 'connecteur fermé');
      const cs = validate(target, argv, { allowRaw });
      const key = `${target.host}:${target.port ?? 623}`;
      // Un BMC plus lent que la cadence de sondage ne doit pas faire grossir sa file sans fin.
      if ((depth.get(key) ?? 0) >= maxQueued) throw new ConnectorError('BUSY', 'trop de commandes IPMI en attente');
      depth.set(key, (depth.get(key) ?? 0) + 1);
      const prev = queues.get(key) ?? Promise.resolve();
      const job = prev.catch(() => {}).then(() => run(target, argv, cs, timeoutMs, maxBytes));
      queues.set(key, job);
      try { return await job; } finally {
        if (queues.get(key) === job) queues.delete(key);
        const left = depth.get(key) - 1;
        if (left > 0) depth.set(key, left); else depth.delete(key);
      }
    },
    async close() { closed = true; queues.clear(); for (const child of children) child.kill(); },
  };
}
