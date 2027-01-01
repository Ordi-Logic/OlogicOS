// Adresses Web d'une entrée du coffre et correspondance avec la page visitée (extension navigateur). Pur, sans E/S.
export const MAX_URLS = 10;

const parse = (value) => {
  try { return new URL(value); } catch { return null; }
};
const isIp = (host) => host.startsWith('[') || /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
const hostOf = (u) => u.hostname.toLowerCase().replace(/\.$/, '');

/** « exemple.fr » → « https://exemple.fr ». Requête et fragment retirés (ils portent souvent des jetons). Invalide → null. */
export function normalizeUrl(input) {
  const text = String(input ?? '').trim();
  const url = parse(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname) return null;
  return url.pathname === '/' ? url.origin : `${url.origin}${url.pathname}`;
}

/**
 * La page `origin` peut-elle recevoir les identifiants enregistrés pour `saved` ?
 * Même hôte, ou sous-domaine d'un nom de domaine enregistré (jamais pour une IP) ; même port ; https ne descend pas en http.
 */
export function urlMatches(saved, origin) {
  const a = parse(saved); const b = parse(origin);
  if (!a || !b || !['http:', 'https:'].includes(b.protocol)) return false;
  if (a.protocol === 'https:' && b.protocol !== 'https:') return false;
  const defaultPorts = !a.port && !b.port; // http enregistré, page passée en https : ports implicites des deux côtés
  if (!defaultPorts && (a.port || (a.protocol === 'https:' ? '443' : '80')) !== (b.port || (b.protocol === 'https:' ? '443' : '80'))) return false;
  const want = hostOf(a); const got = hostOf(b);
  return want === got || (!isIp(want) && !isIp(got) && want.includes('.') && got.endsWith(`.${want}`));
}
