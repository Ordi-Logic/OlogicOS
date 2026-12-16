/** Erreur du coffre : `code` générique (affichable, traduisible) ; ne porte jamais de valeur de secret. */
export function vaultError(statusCode, code, extra = {}) {
  return Object.assign(new Error(code), { statusCode, code, vault: extra });
}
