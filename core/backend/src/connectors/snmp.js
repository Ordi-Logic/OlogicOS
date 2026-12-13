import { createHash } from 'node:crypto';
import snmp from 'net-snmp';
import { ConnectorError, assertHost, assertPort } from './errors.js';

// ObjectType expose aussi des alias (ex. « OCTET STRING ») : on garde les identifiants simples (OctetString, Counter32…).
const TYPE_NAMES = Object.fromEntries(Object.entries(snmp.ObjectType).filter(([k, v]) => typeof v === 'number' && /^[A-Za-z0-9]+$/.test(k)).map(([k, v]) => [v, k]));
const OID = /^\d+(\.\d+)+$/;

/** Convertit une valeur net-snmp en type sérialisable JSON. */
export function convertValue(type, value) {
  if (Buffer.isBuffer(value)) {
    // net-snmp renvoie un Counter64 en entier big-endian de longueur variable (1 à 8 octets) : pas de readBigUInt64BE.
    if (type === snmp.ObjectType.Counter64) return value.length ? BigInt(`0x${value.toString('hex')}`).toString() : '0';
    if (type === snmp.ObjectType.OctetString) {
      const printable = value.every((b) => b === 9 || b === 10 || b === 13 || (b >= 32 && b < 127) || b >= 160);
      return printable ? value.toString('utf8') : `0x${value.toString('hex')}`;
    }
    return `0x${value.toString('hex')}`;
  }
  return typeof value === 'bigint' ? value.toString() : value;
}

function toVarbind(vb) {
  const error = snmp.isVarbindError(vb) ? TYPE_NAMES[vb.type] ?? 'VarbindError' : null;
  return { oid: vb.oid, type: TYPE_NAMES[vb.type] ?? String(vb.type), value: error ? null : convertValue(vb.type, vb.value), ...(error ? { error } : {}) };
}

function mapError(e) {
  if (e instanceof ConnectorError) return e;
  if (e instanceof snmp.RequestTimedOutError || /timed out/i.test(e.message)) return new ConnectorError('TIMEOUT', 'SNMP : pas de réponse', { cause: e });
  if (/auth|decrypt|unknown user|usm/i.test(e.message)) return new ConnectorError('AUTH', `SNMP : ${e.message}`, { cause: e });
  return new ConnectorError('SNMP_ERROR', `SNMP : ${e.message}`, { cause: e });
}

/**
 * Connecteur SNMP v1 / v2c / v3 en lecture (get, walk). Une session UDP par appel, toujours fermée.
 * target : { host, port=161, version: '1'|'2c'|'3', community? , timeoutMs=5000, retries=1,
 *            v3: { user, level: 'noAuthNoPriv'|'authNoPriv'|'authPriv', authProtocol?: 'sha'|'md5'|..., authKey?, privProtocol?: 'aes'|'des', privKey? } }
 */
export function createSnmpConnector({ defaultTimeoutMs = 3000, defaultRetries = 1, idleMs = 60_000, maxOidsPerPdu = 20 } = {}) {
  function session(t) {
    assertHost(t?.host);
    const port = assertPort(t.port, 161);
    const base = { port, retries: t.retries ?? defaultRetries, timeout: t.timeoutMs ?? defaultTimeoutMs, transport: t.host.includes(':') ? 'udp6' : 'udp4' };
    const v = String(t.version ?? '2c');
    if (v === '1' || v === '2c') {
      if (typeof t.community !== 'string' || !t.community) throw new ConnectorError('INVALID_TARGET', 'community requise (v1/v2c)');
      return snmp.createSession(t.host, t.community, { ...base, version: v === '1' ? snmp.Version1 : snmp.Version2c });
    }
    if (v === '3') {
      const u = t.v3 ?? {};
      if (!u.user) throw new ConnectorError('INVALID_TARGET', 'v3.user requis');
      const level = { noAuthNoPriv: snmp.SecurityLevel.noAuthNoPriv, authNoPriv: snmp.SecurityLevel.authNoPriv, authPriv: snmp.SecurityLevel.authPriv }[u.level ?? 'authPriv'];
      if (level === undefined) throw new ConnectorError('INVALID_TARGET', 'v3.level invalide');
      const user = { name: u.user, level };
      if (level >= snmp.SecurityLevel.authNoPriv) {
        user.authProtocol = snmp.AuthProtocols[u.authProtocol ?? 'sha'];
        user.authKey = u.authKey;
        if (!user.authProtocol || !user.authKey) throw new ConnectorError('INVALID_TARGET', 'v3.authProtocol/authKey invalides');
      }
      if (level === snmp.SecurityLevel.authPriv) {
        user.privProtocol = snmp.PrivProtocols[u.privProtocol ?? 'aes'];
        user.privKey = u.privKey;
        if (!user.privProtocol || !user.privKey) throw new ConnectorError('INVALID_TARGET', 'v3.privProtocol/privKey invalides');
      }
      return snmp.createV3Session(t.host, user, { ...base, version: snmp.Version3 });
    }
    throw new ConnectorError('INVALID_TARGET', `version SNMP inconnue : ${v}`);
  }

  const checkOids = (oids) => {
    if (!Array.isArray(oids) || !oids.length || oids.length > 50 || !oids.every((o) => typeof o === 'string' && OID.test(o))) {
      throw new ConnectorError('INVALID_TARGET', 'oids : 1 à 50 OID numériques attendus');
    }
  };

  // Sessions réutilisées par cible (clé = hash de tout ce qui définit la session, secrets inclus : jamais exposé).
  const cache = new Map(); // clé → { s, uses, timer }
  const keyOf = (t) => createHash('sha256').update(JSON.stringify([t.host, t.port ?? 161, String(t.version ?? '2c'), t.community ?? null, t.v3 ?? null, t.timeoutMs ?? null, t.retries ?? null])).digest('hex');
  const drop = (key, entry) => { if (cache.get(key) === entry) cache.delete(key); clearTimeout(entry.timer); try { entry.s.close(); } catch { /* déjà fermée */ } };
  let closed = false;

  const withSession = async (target, fn) => {
    if (closed) throw new ConnectorError('CLOSED', 'connecteur SNMP fermé');
    const key = keyOf(target ?? {});
    let entry = cache.get(key);
    if (!entry) {
      const s = session(target);
      entry = { s, uses: 0, timer: null };
      const e0 = entry;
      s.on('error', () => drop(key, e0)); // erreur de socket : recréée au prochain appel
      s.on('close', () => { if (cache.get(key) === e0) cache.delete(key); clearTimeout(e0.timer); });
      cache.set(key, entry);
    }
    clearTimeout(entry.timer);
    entry.uses++;
    try { return await fn(entry.s); } catch (e) {
      const err = mapError(e);
      if (err.code === 'SNMP_ERROR') drop(key, entry); // session douteuse : on repart d'une neuve
      throw err;
    } finally {
      if (--entry.uses === 0 && cache.get(key) === entry) {
        entry.timer = setTimeout(() => drop(key, entry), idleMs);
        entry.timer.unref?.();
      }
    }
  };

  return {
    /** GET : retourne [{ oid, type, value, error? }] — un OID absent est signalé par `error`, pas par une exception. */
    get: async (target, oids) => {
      checkOids(oids);
      // Paquets de ≤ maxOidsPerPdu OIDs (PDU trop gros = rejeté par certains équipements), ordre préservé.
      return withSession(target, async (s) => {
        const out = [];
        for (let i = 0; i < oids.length; i += maxOidsPerPdu) {
          const part = oids.slice(i, i + maxOidsPerPdu);
          out.push(...await new Promise((res, rej) => s.get(part, (e, vbs) => (e ? rej(e) : res(vbs.map(toVarbind))))));
        }
        return out;
      });
    },
    stats: () => ({ sessions: cache.size }),
    async close() {
      closed = true;
      for (const [k, e] of [...cache]) drop(k, e);
    },
    /** WALK d'un sous-arbre (GETBULK en v2c/v3). Borné par maxResults. */
    walk: async (target, oid, { maxRepetitions = 20, maxResults = 5000 } = {}) => {
      checkOids([oid]);
      return withSession(target, (s) => new Promise((res, rej) => {
        const out = [];
        s.subtree(oid, maxRepetitions, (vbs) => {
          try {
            for (const vb of vbs) {
              if (snmp.isVarbindError(vb)) continue;
              out.push(toVarbind(vb));
              if (out.length >= maxResults) return true; // true = arrêter
            }
          } catch (e) { rej(e); return true; } // une exception ici (callback net-snmp) ferait tomber le processus
          return false;
        }, (e) => (e ? rej(e) : res(out)));
      }));
    },
  };
}

/**
 * Récepteur de traps v1/v2c. N'accepte que les communautés listées (sinon : pas de démarrage, jamais de
 * récepteur ouvert). Limité à `maxPerSecond` traps/s. Émet `core.snmp.trap` sur le bus ;
 * `source` est l'adresse UDP émettrice (falsifiable en v1/v2c : à traiter comme une indication).
 */
export function createTrapReceiver({ port, address = '0.0.0.0', communities = [], bus, log = { info() {}, warn() {} }, maxPerSecond = 100 }) {
  if (!communities.length) throw new ConnectorError('INVALID_TARGET', 'au moins une community requise pour le récepteur de traps');
  let windowStart = Date.now(); let count = 0; let dropped = 0;
  let receiver;

  return {
    start: () => new Promise((resolve, reject) => {
      let settled = false;
      receiver = snmp.createReceiver({ port, address, disableAuthorization: false, includeAuthentication: false, transport: 'udp4' }, (err, n) => {
        if (err) { if (!settled) { settled = true; reject(err); } else log.warn({ err: err.message }, 'Trap SNMP rejeté'); return; }
        const now = Date.now();
        if (now - windowStart >= 1000) { windowStart = now; count = 0; }
        if (++count > maxPerSecond) { dropped++; return; }
        bus.emit({
          type: 'core.snmp.trap', severity: 'info',
          payload: { source: n.rinfo?.address, pduType: n.pdu?.type, varbinds: (n.pdu?.varbinds ?? []).map(toVarbind) },
        });
      });
      for (const c of communities) receiver.getAuthorizer().addCommunity(c);
      setImmediate(() => { if (!settled) { settled = true; log.info({ port }, 'Récepteur de traps SNMP démarré'); resolve(); } });
    }),
    stop: () => receiver?.close(),
    stats: () => ({ dropped }),
  };
}
