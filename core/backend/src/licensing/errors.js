/** Erreur de licence : `code` générique (jamais de clé ni de payload dans le message), `statusCode` HTTP associé. */
export class LicenseError extends Error {
  constructor(code, statusCode = 400, details = {}) {
    super(code);
    this.name = 'LicenseError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}
