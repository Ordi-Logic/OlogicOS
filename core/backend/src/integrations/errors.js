/** Codes génériques uniquement : jamais de message brut d'un SDK/serveur (il pourrait contenir un secret ou une URL). */
export const CODES = ['NOT_FOUND', 'DISABLED', 'NOT_CONFIGURED', 'INVALID_CATEGORY', 'INVALID_INPUT', 'INVALID_TARGET', 'AUTH', 'TIMEOUT', 'CONNECT', 'TLS', 'QUOTA', 'TOO_LARGE', 'UNSUPPORTED', 'FAILED'];

export class IntegrationError extends Error {
  constructor(code, { cause } = {}) {
    super(code, cause ? { cause } : undefined);
    this.name = 'IntegrationError';
    this.code = CODES.includes(code) ? code : 'FAILED';
  }
}

/** Convertit n'importe quelle erreur (SDK, connecteur, système) en IntegrationError au code générique. */
export function toIntegrationError(e) {
  if (e instanceof IntegrationError) return e;
  const c = String(e?.code ?? e?.name ?? '');
  const status = e?.$metadata?.httpStatusCode ?? e?.status ?? e?.response?.status ?? e?.responseCode;
  let code = 'FAILED';
  if (['TIMEOUT', 'CONNECT', 'TLS', 'AUTH', 'TOO_LARGE', 'INVALID_TARGET', 'NOT_FOUND'].includes(c)) code = c;
  else if (/TIMEDOUT|TimeoutError|AbortError|ETIMEDOUT|ESOCKET.*TIMEOUT/i.test(c + e?.message)) code = 'TIMEOUT';
  else if (/ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ECONNRESET|EAI_AGAIN|ENETUNREACH/.test(c)) code = 'CONNECT';
  else if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS/.test(c)) code = 'TLS';
  else if (status === 401 || status === 403 || /EAUTH|AuthenticationFailed|InvalidAccessKeyId|SignatureDoesNotMatch|ERR_SSH_AUTH|invalid_grant|Authentication failed/i.test(c + (e?.message ?? ''))) code = 'AUTH';
  else if (status === 404 || c === 'ENOENT' || c === 'NoSuchKey' || c === 'NotFound') code = 'NOT_FOUND';
  else if (status === 413) code = 'TOO_LARGE';
  else if (status === 429 || /QuotaExceeded|rateLimitExceeded|storageQuotaExceeded|ENOSPC/.test(c + (e?.message ?? ''))) code = 'QUOTA';
  return new IntegrationError(code, { cause: e });
}
