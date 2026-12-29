import net from 'node:net';
import { ConnectorError } from './errors.js';
import { ipToInt, classifyIp } from './net.js';

const MAX_BYTES = 256 * 1024;
const NAME = /^[A-Za-z0-9._-]{1,64}$/;
/** `"valeur"` NUT : seuls `\"` et `\\` sont échappés. */
const unquote = (s) => s.replace(/\\(["\\])/g, '$1');

/**
 * Connecteur NUT (Network UPS Tools, TCP 3493) en LECTURE SEULE : `LIST UPS` et `LIST VAR`. Aucune commande
 * d'action ni identifiant. Cible : IPv4 privée littérale uniquement ; réponse bornée.
 * Erreurs : INVALID_TARGET | TIMEOUT | CONNECT | NOT_FOUND | AUTH | PROTOCOL | TOO_LARGE.
 * `allowLoopback` est réservé aux tests.
 */
export function createNutConnector({ allowLoopback = false } = {}) {
  function assertTarget(host, port) {
    const n = ipToInt(host);
    if (n === null) throw new ConnectorError('INVALID_TARGET', 'adresse IPv4 attendue');
    const loop = allowLoopback && host.startsWith('127.');
    if (!loop && classifyIp(n) !== 'private') throw new ConnectorError('INVALID_TARGET', 'adresse privée attendue');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ConnectorError('INVALID_TARGET', 'port invalide');
  }

  /** Envoie une commande `LIST …` et rend les lignes comprises entre BEGIN et END. */
  function list({ host, port = 3493, timeoutMs = 5000, signal } = {}, what) {
    assertTarget(host, port);
    const t = Math.min(Math.max(Number(timeoutMs) || 5000, 200), 20_000);
    return new Promise((resolve, reject) => {
      const sock = net.connect({ host, port });
      let buf = '';
      let settled = false;
      const done = (err, lines) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        sock.destroy();
        if (err) reject(err); else resolve(lines);
      };
      const fail = (code, message) => done(new ConnectorError(code, message));
      const onAbort = () => fail('TIMEOUT', 'lecture annulée');
      const timer = setTimeout(() => fail('TIMEOUT', 'NUT : délai dépassé'), t);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) return onAbort();
      sock.setEncoding('utf8');
      sock.once('connect', () => sock.write(`LIST ${what}\n`));
      sock.on('data', (chunk) => {
        buf += chunk;
        if (buf.length > MAX_BYTES) return fail('TOO_LARGE', 'réponse NUT trop volumineuse');
        const lines = buf.split('\n').slice(0, -1).map((l) => l.replace(/\r$/, ''));
        const first = lines[0];
        if (first === undefined) return undefined;
        if (first.startsWith('ERR ')) {
          const code = first.slice(4).split(' ')[0];
          if (code === 'UNKNOWN-UPS') return fail('NOT_FOUND', 'onduleur inconnu du serveur NUT');
          if (code === 'ACCESS-DENIED') return fail('AUTH', 'accès refusé par le serveur NUT');
          return fail('PROTOCOL', `serveur NUT : ${/^[A-Z-]{1,40}$/.test(code) ? code : 'erreur'}`);
        }
        if (first !== `BEGIN LIST ${what}`) return fail('PROTOCOL', 'réponse NUT inattendue');
        const end = lines.indexOf(`END LIST ${what}`);
        if (end !== -1) done(null, lines.slice(1, end));
        return undefined;
      });
      sock.once('end', () => fail('PROTOCOL', 'réponse NUT incomplète'));
      sock.once('error', () => fail('CONNECT', 'serveur NUT injoignable'));
      return undefined;
    });
  }

  return {
    /** → [{ name, description }] */
    async listUps(target) {
      const out = [];
      for (const line of await list(target, 'UPS')) {
        const m = /^UPS (\S+) "(.*)"$/.exec(line);
        if (m) out.push({ name: m[1], description: unquote(m[2]) });
      }
      return out;
    },
    /** → { 'battery.charge': '100', 'ups.status': 'OL', … } */
    async listVars(target, ups) {
      if (typeof ups !== 'string' || !NAME.test(ups)) throw new ConnectorError('INVALID_TARGET', 'nom d\'onduleur invalide');
      const vars = {};
      for (const line of await list(target, `VAR ${ups}`)) {
        const m = /^VAR \S+ ([A-Za-z0-9._-]{1,80}) "(.*)"$/.exec(line);
        if (m) vars[m[1]] = unquote(m[2]).slice(0, 200);
      }
      return vars;
    },
  };
}
