// Cibles de connexion dérivées de la configuration d'instance (validée) ; aucune URL libre n'est acceptée.
export class PrinterError extends Error {
  constructor(code, details) { super(code); this.name = 'PrinterError'; this.code = code; if (details) this.details = details; }
}

const HOST = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
const IPP_PATH = /^\/[A-Za-z0-9._~\/-]{0,127}$/;
export const MEDIA = ['na_letter_8.5x11in', 'iso_a4_210x297mm'];
export const PROTOCOLS = ['auto', 'snmp', 'ipp'];

const port = (v, d) => { const n = v === undefined || v === null || v === '' ? d : Number(v); return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null; };

/** Normalise + valide la configuration. Lève PrinterError('invalid_config'). Jamais de secret dans l'erreur. */
export function normalizeConfig(raw = {}) {
  const host = String(raw.host ?? '').trim();
  if (!HOST.test(host)) throw new PrinterError('invalid_config');
  const protocol = raw.protocol ?? 'auto';
  const snmpVersion = String(raw.snmpVersion ?? '2c');
  const ippPath = String(raw.ippPath ?? '/ipp/print');
  const snmpPort = port(raw.snmpPort, 161); const ippPort = port(raw.ippPort, 631);
  if (!PROTOCOLS.includes(protocol) || !['1', '2c', '3'].includes(snmpVersion) || !IPP_PATH.test(ippPath) || !snmpPort || !ippPort) throw new PrinterError('invalid_config');
  const media = MEDIA.includes(raw.defaultMediaSize) ? raw.defaultMediaSize : MEDIA[0];
  return {
    host, protocol, snmpVersion, snmpPort, ippPort, ippPath,
    snmpCommunity: raw.snmpCommunity ? String(raw.snmpCommunity) : 'public',
    v3: { user: raw.username ? String(raw.username) : '', authProtocol: raw.authProtocol, authKey: raw.authKey, privProtocol: raw.privProtocol, privKey: raw.privKey },
    ippUseTls: raw.ippUseTls === true, ignoreSslErrors: raw.ignoreSslErrors !== false,
    rawPdf: raw.rawPdf === true, printEnabled: raw.printEnabled !== false, defaultMediaSize: media, defaultDuplex: raw.defaultDuplex !== false,
    location: raw.location ? String(raw.location).slice(0, 120) : '',
    pollingIntervalSec: Math.min(Math.max(Number(raw.pollingIntervalSec) || 120, 30), 3600),
  };
}

/** Cible du connecteur SNMP (niveau v3 déduit des clés fournies). */
export function snmpTarget(cfg) {
  const t = { host: cfg.host, port: cfg.snmpPort, version: cfg.snmpVersion, timeoutMs: 2500, retries: 1 };
  if (cfg.snmpVersion === '3') {
    const v = cfg.v3;
    const level = v.privKey ? 'authPriv' : v.authKey ? 'authNoPriv' : 'noAuthNoPriv';
    t.v3 = { user: v.user, level, authProtocol: v.authProtocol || 'sha', authKey: v.authKey, privProtocol: v.privProtocol || 'aes', privKey: v.privKey };
  } else t.community = cfg.snmpCommunity;
  return t;
}

export const ippUrl = (cfg) => `${cfg.ippUseTls ? 'https' : 'http'}://${cfg.host}:${cfg.ippPort}${cfg.ippPath}`;
/** URI IPP annoncée dans printer-uri (schéma ipp/ipps). */
export const ippPrinterUri = (cfg) => `${cfg.ippUseTls ? 'ipps' : 'ipp'}://${cfg.host}:${cfg.ippPort}${cfg.ippPath}`;

/** Code générique (jamais de message brut) à partir d'une erreur de connecteur. */
export const codeOf = (e) => {
  const c = String(e?.code ?? '');
  if (['TIMEOUT', 'AUTH', 'TLS', 'CONNECT', 'INVALID_TARGET'].includes(c)) return c === 'CONNECT' ? 'UNREACHABLE' : c;
  if (e instanceof PrinterError) return e.code;
  return 'FAILED';
};
