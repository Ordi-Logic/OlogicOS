// Validation des entrées avant tout appel BMC : rien de variable ne part vers Redfish ou ipmitool sans passer ici.
export class OobError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}

const HOST = /^(?!-)[A-Za-z0-9.-]{1,253}$/;
const IPV6 = /^[0-9a-fA-F:]{2,45}$/;
const USER = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,63}$/;

export const VENDORS = ['dell-idrac', 'supermicro-ipmi', 'generic-redfish', 'generic-ipmi'];
export const PROTOCOLS = ['redfish', 'ipmi', 'hybrid'];
export const POWER_ACTIONS = ['On', 'ForceOff', 'GracefulShutdown', 'ForceRestart', 'PowerCycle'];
export const MCP_POWER_ACTIONS = ['On', 'GracefulShutdown', 'PowerCycle', 'ForceRestart'];
export const FAN_MIN = 15;
export const FAN_MAX = 100;

const bad = () => new OobError('invalid_input');

export function checkPower(v, allowed = POWER_ACTIONS) { if (!allowed.includes(v)) throw bad(); return v; }
export function checkPercent(v) {
  const n = typeof v === 'string' && /^\d{1,3}$/.test(v) ? Number(v) : v;
  if (!Number.isInteger(n) || n < FAN_MIN || n > FAN_MAX) throw bad();
  return n;
}
/** Pourcentage → octet raw « 0xNN » (n est déjà un entier 15–100). */
export const hexByte = (n) => `0x${checkPercent(n).toString(16).padStart(2, '0')}`;

/**
 * Normalise la configuration d'instance (secret déjà déchiffré) en une structure sûre.
 * `protocol` effectif : les fournisseurs « generic-* » imposent leur moteur.
 */
export function normConfig(cfg = {}) {
  const host = typeof cfg.host === 'string' ? cfg.host.trim() : '';
  if (!HOST.test(host) && !IPV6.test(host)) throw new OobError('invalid_target');
  const username = typeof cfg.username === 'string' ? cfg.username : '';
  if (!USER.test(username)) throw new OobError('invalid_target');
  if (typeof cfg.password !== 'string' || !cfg.password || /[\0\r\n]/.test(cfg.password)) throw new OobError('AUTH');
  const vendor = cfg.vendor === undefined || cfg.vendor === '' ? 'dell-idrac' : cfg.vendor;
  if (!VENDORS.includes(vendor)) throw new OobError('invalid_target');
  let protocol = cfg.protocol === undefined || cfg.protocol === '' ? 'hybrid' : cfg.protocol;
  if (!PROTOCOLS.includes(protocol)) throw new OobError('invalid_target');
  if (vendor === 'generic-redfish') protocol = 'redfish';
  if (vendor === 'generic-ipmi') protocol = 'ipmi';
  const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) && v !== '' && v !== null && v !== undefined ? Math.min(Math.max(n, lo), hi) : d; };
  return {
    host, httpsPort: Math.round(num(cfg.httpsPort, 443, 1, 65535)), username, password: cfg.password, vendor, protocol,
    insecure: cfg.ignoreSslErrors !== false,
    pollSec: num(cfg.pollingIntervalSec, 15, 5, 3600),
    manualEnabled: cfg.enableManualFanControl === true,
    maxTempC: num(cfg.maxTempThresholdC, 75, 30, 110),
    useRedfish: protocol !== 'ipmi',
    useIpmi: protocol !== 'redfish',
  };
}
