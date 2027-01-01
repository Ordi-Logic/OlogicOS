/** Erreur uniforme des connecteurs. `code` : TIMEOUT | CONNECT | AUTH | TLS | PROTOCOL | TOO_LARGE | INVALID_TARGET | CLOSED | SNMP_ERROR | HOST_KEY | IPMI_ERROR | AUTH_UNSUPPORTED (WinRM) | MSSQL_ERROR | PG_ERROR | NOT_FOUND | CONFLICT | NOT_MODIFIED (Docker) | BUSY (file pleine) */
export class ConnectorError extends Error {
  constructor(code, message, { cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'ConnectorError';
    this.code = code;
  }
}

/** Retire les identifiants d'une chaîne susceptible d'être journalisée (user:pass@host). */
export const redact = (s) => String(s).replace(/(\/\/)[^/@\s]+@/g, '$1***@');

const HOST = /^[A-Za-z0-9._:%\-[\]]{1,253}$/;
export function assertHost(host) {
  if (typeof host !== 'string' || !HOST.test(host)) throw new ConnectorError('INVALID_TARGET', 'host invalide');
  return host;
}

export function assertPort(port, dflt) {
  const p = port ?? dflt;
  if (!Number.isInteger(p) || p < 1 || p > 65535) throw new ConnectorError('INVALID_TARGET', 'port invalide');
  return p;
}
