// Validation des entrées : toute valeur qui part vers l'hôte passe ici. Les erreurs exposées sont des codes, jamais un message brut.
export class WinError extends Error {
  constructor(code) { super(code); this.code = code; }
}
const bad = (code = 'invalid_input') => new WinError(code);

export const MASK = '********';
const HOST = /^[A-Za-z0-9.-]{1,253}$/;
const IPV6 = /^[0-9A-Fa-f:.]{2,45}$/;
// DOMAINE\compte, .\compte, compte, compte@domaine
const USER = /^(?:[A-Za-z0-9._-]{1,64}\\)?[A-Za-z0-9._@$-]{1,128}$/;
const CONFIG_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
// Nom court de service. Ni joker (* ? [ ]), ni guillemet, ni séparateur : utilisé en -Name et dans un filtre WQL.
const SERVICE = /^[A-Za-z0-9_.$-](?:[A-Za-z0-9_.$ -]{0,254}[A-Za-z0-9_.$-])?$/;

const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) && v !== '' && v !== null && v !== undefined ? Math.round(Math.min(Math.max(n, lo), hi)) : d; };
const bool = (v, d) => (v === true || v === 'true' ? true : v === false || v === 'false' ? false : d);
const secret = (v) => (typeof v === 'string' && v && v !== MASK && !/\0/.test(v) ? v : undefined);
const str = (v) => (typeof v === 'string' ? v.trim() : '');
/** Empreinte facultative ; `none` (envoyé par le formulaire quand le champ est vidé) = pas d'épinglage. */
const pin = (v) => { const s = str(v); return s && s.toLowerCase() !== 'none' ? s : undefined; };

export const DEFAULT_CONFIGURATION = 'OlogicOS-Monitoring';

export function parseServiceList(v) {
  return [...new Set(str(v).split(',').map((s) => s.trim()).filter((s) => SERVICE.test(s)))].slice(0, 100);
}

/** Normalise la configuration d'instance. Lève `invalid_target` / `invalid_auth` / `AUTH_UNSUPPORTED`. */
export function normConfig(cfg = {}) {
  const host = str(cfg.host);
  if (!HOST.test(host) && !IPV6.test(host)) throw bad('invalid_target');
  const username = str(cfg.username);
  if (!USER.test(username)) throw bad('invalid_target');
  const transport = cfg.transport === 'ssh' ? 'ssh' : 'winrm';
  const authType = cfg.authType === 'privateKey' ? 'privateKey' : 'password';
  const password = secret(cfg.password);
  const privateKey = secret(cfg.privateKey);
  if (authType === 'password' && !password) throw bad('invalid_auth');
  if (authType === 'privateKey' && (!privateKey || transport !== 'ssh')) throw bad('invalid_auth');
  const winrmAuthType = ['ntlm', 'negotiate', 'kerberos'].includes(cfg.winrmAuthType) ? cfg.winrmAuthType : 'negotiate';
  if (transport === 'winrm' && winrmAuthType === 'kerberos') throw bad('AUTH_UNSUPPORTED');
  const configurationName = cfg.winrmConfigurationName === undefined ? DEFAULT_CONFIGURATION : str(cfg.winrmConfigurationName);
  if (configurationName && !CONFIG_NAME.test(configurationName)) throw bad('invalid_target');
  const useSsl = bool(cfg.winrmUseSsl, true);
  return {
    host, transport, username, authType,
    password: authType === 'password' ? password : undefined,
    privateKey: authType === 'privateKey' ? privateKey : undefined,
    winrm: {
      port: num(cfg.winrmPort, useSsl ? 5986 : 5985, 1, 65535), useSsl, auth: winrmAuthType, configurationName,
      insecure: bool(cfg.winrmAllowInsecureCert, true), certSha256: pin(cfg.winrmCertSha256),
    },
    ssh: { port: num(cfg.sshPort, 22, 1, 65535), hostKeySha256: pin(cfg.sshHostKeySha256) },
    monitoredServices: parseServiceList(cfg.monitoredServices),
    alertOnAllAutoServices: bool(cfg.alertOnAllAutoServices, true),
    pollMs: num(cfg.pollingIntervalSec, 60, 15, 3600) * 1000,
    updatesEveryMs: num(cfg.updatesCheckIntervalHours, 6, 0, 168) * 3_600_000,
  };
}

export const SERVICE_ACTIONS = ['start', 'stop', 'restart'];

/** Services dont l'arrêt couperait la supervision, la sécurité ou l'hôte. Même liste dans le script JEA (ui/jeaScript.ts). */
export const PROTECTED_SERVICES = [
  'WinRM', 'sshd', 'EventLog', 'WinDefend', 'WdNisSvc', 'Sense', 'mpssvc', 'BFE', 'RpcSs', 'RpcEptMapper', 'DcomLaunch', 'Winmgmt',
  'LSM', 'SamSs', 'Netlogon', 'NTDS', 'Kdc', 'gpsvc', 'ProfSvc', 'Schedule', 'PlugPlay', 'Power', 'CryptSvc', 'Dhcp', 'Dnscache', 'nsi',
];
const PROTECTED = new Set(PROTECTED_SERVICES.map((s) => s.toLowerCase()));

export function checkService(name, action) {
  if (typeof name !== 'string' || !SERVICE.test(name)) throw bad('invalid_service');
  if (!SERVICE_ACTIONS.includes(action)) throw bad('invalid_action');
  if (action !== 'start' && PROTECTED.has(name.toLowerCase())) throw bad('PROTECTED_SERVICE');
  return name;
}
