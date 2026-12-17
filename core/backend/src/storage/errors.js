/** Codes génériques uniquement : jamais de message brut d'un serveur ou d'un SDK (il pourrait contenir un secret, un hôte ou un chemin interne). */
export const CODES = ['NOT_FOUND', 'EXISTS', 'NOT_EMPTY', 'NOT_DIR', 'IS_DIR', 'FORBIDDEN', 'READ_ONLY', 'DISABLED', 'NOT_CONFIGURED', 'INVALID_INPUT', 'INVALID_TARGET', 'AUTH', 'TIMEOUT', 'CONNECT', 'TLS', 'QUOTA', 'TOO_LARGE', 'UNSUPPORTED', 'ABORTED', 'FAILED'];

export class StorageError extends Error {
  constructor(code, { cause } = {}) {
    super(code, cause ? { cause } : undefined);
    this.name = 'StorageError';
    this.code = CODES.includes(code) ? code : 'FAILED';
  }
}

const FS_CODES = { ENOENT: 'NOT_FOUND', EEXIST: 'EXISTS', ENOTEMPTY: 'NOT_EMPTY', ENOTDIR: 'NOT_DIR', EISDIR: 'IS_DIR', EACCES: 'FORBIDDEN', EPERM: 'FORBIDDEN', EROFS: 'READ_ONLY', ENOSPC: 'QUOTA', EDQUOT: 'QUOTA', ENAMETOOLONG: 'INVALID_INPUT' };

/** Convertit n'importe quelle erreur (SDK, protocole, système) en StorageError au code générique. */
export function toStorageError(e) {
  if (e instanceof StorageError) return e;
  const c = String(e?.code ?? e?.name ?? '');
  const text = `${c} ${e?.message ?? ''}`;
  const status = e?.$metadata?.httpStatusCode ?? e?.status ?? e?.response?.status;
  let code = 'FAILED';
  if (CODES.includes(c)) code = c; // IntegrationError, ConnectorError : mêmes codes génériques
  else if (FS_CODES[c]) code = FS_CODES[c];
  else if (e?.name === 'AbortError' || c === 'ABORT_ERR') code = 'ABORTED';
  else if (/TIMEDOUT|TimeoutError|timed out/i.test(text)) code = 'TIMEOUT';
  else if (/ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ECONNRESET|EAI_AGAIN|ENETUNREACH|EPIPE/.test(text)) code = 'CONNECT';
  else if (/CERT_|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS/.test(text)) code = 'TLS';
  else if (status === 401 || /AuthenticationFailed|InvalidAccessKeyId|SignatureDoesNotMatch|authentication|invalid_grant/i.test(text)) code = 'AUTH';
  else if (status === 403 || /permission denied|AccessDenied/i.test(text)) code = 'FORBIDDEN';
  else if (status === 404 || /NoSuchKey|NoSuchBucket|NotFound|No such file/.test(text)) code = 'NOT_FOUND';
  else if (status === 413) code = 'TOO_LARGE';
  else if (status === 429 || status === 507 || /QuotaExceeded|storageQuotaExceeded/.test(text)) code = 'QUOTA';
  return new StorageError(code, { cause: e });
}
