/** Erreur d'authentification externe : `code` générique uniquement (jamais de message de l'annuaire/IdP, qui pourrait révéler hôte, DN ou secret). */
export class ExternalAuthError extends Error {
  constructor(code, status = 401) { super(code); this.name = 'ExternalAuthError'; this.code = code; this.status = status; }
}
