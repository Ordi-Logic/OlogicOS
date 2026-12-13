// Validation des entrées avant tout envoi vers le contrôleur : rien de variable ne part en CLI sans passer ici.
// Les erreurs portent un code (jamais de texte brut ni de secret).
export class CmeError extends Error {
  constructor(code, details) { super(code); this.code = code; if (details) this.details = details; }
}
const bad = (code = 'invalid_input') => new CmeError(code);

const HOST = /^(?!-)[A-Za-z0-9.-]{1,253}$/;
const IPV6 = /^[0-9a-fA-F:]{2,45}$/;
const USER = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,63}$/;
export const AP_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const MAC = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/;

// Bandes AireOS : « b » = 2,4 GHz (802.11b/g/n), « a » = 5 GHz.
export const CHANNELS = {
  b: new Set(Array.from({ length: 13 }, (_, i) => i + 1)),
  a: new Set([36, 40, 44, 48, 52, 56, 60, 64, 100, 104, 108, 112, 116, 120, 124, 128, 132, 136, 140, 144, 149, 153, 157, 161, 165]),
};
export const TX_LEVELS = [1, 2, 3, 4, 5, 6, 7, 8];

export const checkApName = (v) => { if (typeof v !== 'string' || !AP_NAME.test(v)) throw bad(); return v; };
export function checkWlanId(v) {
  const n = typeof v === 'string' && /^\d{1,3}$/.test(v) ? Number(v) : v;
  if (!Number.isInteger(n) || n < 1 || n > 512) throw bad();
  return n;
}
export function checkMac(v) {
  const m = normMac(v);
  if (!m) throw bad();
  return m;
}
/** aa:bb:cc:dd:ee:ff (minuscules) depuis aa-bb-…, aabb.ccdd.eeff, aabbccddeeff ; null sinon. */
export function normMac(v) {
  if (typeof v !== 'string') return null;
  const hex = v.trim().toLowerCase().replace(/[:.-]/g, '');
  if (!/^[0-9a-f]{12}$/.test(hex)) return null;
  const out = hex.match(/../g).join(':');
  return MAC.test(out) ? out : null;
}
export function checkSlot(v) {
  const n = typeof v === 'string' && /^\d$/.test(v) ? Number(v) : v;
  if (n !== 0 && n !== 1) throw bad();
  return n;
}
export function checkTxLevel(v) {
  if (v === 'auto') return 'auto';
  const n = typeof v === 'string' && /^\d$/.test(v) ? Number(v) : v;
  if (!TX_LEVELS.includes(n)) throw bad();
  return n;
}
export function checkChannel(v, band) {
  if (v === 'auto') return 'auto';
  const n = typeof v === 'string' && /^\d{1,3}$/.test(v) ? Number(v) : v;
  if (!CHANNELS[band]?.has(n)) throw bad();
  return n;
}
export function checkSeconds(v, lo = 1, hi = 300) {
  const n = typeof v === 'string' && /^\d{1,4}$/.test(v) ? Number(v) : v;
  if (!Number.isInteger(n) || n < lo || n > hi) throw bad();
  return n;
}

/** Normalise la configuration d'une instance (secrets déjà déchiffrés par le cœur). */
export function normConfig(cfg = {}) {
  const host = typeof cfg.host === 'string' ? cfg.host.trim() : '';
  if (!HOST.test(host) && !IPV6.test(host)) throw bad('invalid_target');
  const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) && v !== '' && v !== null && v !== undefined ? Math.round(Math.min(Math.max(n, lo), hi)) : d; };
  const username = typeof cfg.username === 'string' ? cfg.username.trim() : '';
  if (!USER.test(username)) throw bad('invalid_target');
  const secret = (v) => (typeof v === 'string' && v && !/[\0\r\n]/.test(v) ? v : undefined);
  const password = secret(cfg.password);
  if (password === undefined) throw bad('invalid_target');
  const snmpVersion = cfg.snmpVersion === 'v3' ? 'v3' : 'v2c';
  const snmpEnabled = cfg.snmpEnabled === true || cfg.snmpEnabled === 'true';
  const out = {
    host, sshPort: num(cfg.sshPort, 22, 1, 65535), username, password,
    hostKeySha256: typeof cfg.sshHostKeySha256 === 'string' && cfg.sshHostKeySha256.trim() ? cfg.sshHostKeySha256.trim() : undefined,
    snmpEnabled, snmpVersion, snmpPort: num(cfg.snmpPort, 161, 1, 65535), snmpCommunity: secret(cfg.snmpCommunity),
    snmpV3: snmpVersion === 'v3' ? { user: String(cfg.snmpV3User ?? ''), level: ['noAuthNoPriv', 'authNoPriv', 'authPriv'].includes(cfg.snmpV3Level) ? cfg.snmpV3Level : 'authPriv', authKey: secret(cfg.snmpV3AuthKey), privKey: secret(cfg.snmpV3PrivKey) } : undefined,
    pollSec: num(cfg.pollingIntervalSec, 30, 10, 3600),
  };
  // SNMP demandé mais incomplet : on le désactive (la collecte CLI reste possible) plutôt que de bloquer l'instance.
  if (out.snmpEnabled && ((snmpVersion === 'v2c' && !out.snmpCommunity) || (snmpVersion === 'v3' && !out.snmpV3.user))) out.snmpEnabled = false;
  return out;
}

/** Masque secrets, hachages et communautés d'une sortie de configuration. */
export function redactConfig(text) {
  const SECRET = /(password|passwd|secret|community|psk|passphrase|pass-phrase|key|auth-token|shared-key)\b/i;
  return String(text ?? '').split('\n').map((l) => {
    const m = SECRET.exec(l);
    return m ? `${l.slice(0, m.index + m[0].length)} ********` : l;
  }).join('\n');
}
