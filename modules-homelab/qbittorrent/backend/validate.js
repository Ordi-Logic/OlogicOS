// Validation stricte de toute valeur destinée à une requête qBittorrent (listes blanches, jamais de chemin libre).
const bad = () => { throw Object.assign(new Error('invalid_input'), { code: 'invalid_input' }); };
const CTRL = /[\u0000-\u001f\u007f]/;
const HASH = /^([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$/;
export const MAX_HASHES = 500;

/** Un hash (info-hash v1 40 hex / v2 64 hex), en minuscules. */
export const hash = (v) => { if (typeof v !== 'string' || !HASH.test(v)) bad(); return v.toLowerCase(); };

/** Liste de hashes ; `'all'` seulement si `allowAll`. Retourne `'all'` ou un tableau dédoublonné. */
export const hashes = (v, { allowAll = false } = {}) => {
  if (v === 'all') { if (!allowAll) bad(); return 'all'; }
  if (!Array.isArray(v) || !v.length || v.length > MAX_HASHES) bad();
  return [...new Set(v.map(hash))];
};

export const category = (v) => {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string' || v.length > 100 || CTRL.test(v) || /[\\]|\.\./.test(v)) bad();
  return v.trim();
};

/** Tags : tableau ou chaîne « a, b » ; sans virgule dans un tag, ≤ 20 tags de ≤ 50 caractères. */
export const tags = (v) => {
  if (v === undefined || v === null || v === '') return [];
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : bad();
  const out = list.map((x) => (typeof x === 'string' ? x.trim() : bad())).filter(Boolean);
  if (out.length > 20 || out.some((x) => x.length > 50 || CTRL.test(x) || x.includes(','))) bad();
  return [...new Set(out)];
};

/** Dossier de sauvegarde : chemin absolu (POSIX ou Windows), sans `..` ni caractère de contrôle. */
export const savePath = (v) => {
  if (v === undefined || v === null || v === '') return '';
  if (typeof v !== 'string' || v.length > 400 || CTRL.test(v) || v.split(/[\\/]/).includes('..')) bad();
  if (!/^(\/|[A-Za-z]:[\\/]|\\\\)/.test(v)) bad();
  return v;
};

const PRIVATE_V4 = /^(127\.|0\.|169\.254\.)/;
/** Hôte refusé pour une URL .torrent (qBittorrent la télécharge côté serveur) : boucle locale / lien local. */
export const forbiddenHost = (host) => {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h.endsWith('.localhost') || PRIVATE_V4.test(h) || h === '::1' || h === '::' || /^fe[89ab][0-9a-f]:/.test(h) || h.startsWith('::ffff:127.');
};

/** Une URL d'ajout : `magnet:?xt=urn:btih:…` ou `http(s)://…` (sans identifiants, hors boucle locale). */
export const addUrl = (raw) => {
  if (typeof raw !== 'string') bad();
  const s = raw.trim();
  if (!s || s.length > 4096 || CTRL.test(s)) bad();
  if (/^magnet:\?/i.test(s)) {
    if (!/[?&]xt=urn:(btih|btmh):[A-Za-z0-9]{32,64}/i.test(s)) bad();
    return s;
  }
  let u;
  try { u = new URL(s); } catch { bad(); }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || forbiddenHost(u.hostname)) bad();
  return s;
};

/** Texte multi-lignes (ou tableau) d'URLs → tableau dédoublonné validé (≤ 50). */
export const addUrls = (v) => {
  if (v === undefined || v === null || v === '') return [];
  const lines = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\r?\n/) : bad();
  const out = [...new Set(lines.map((l) => (typeof l === 'string' ? l.trim() : bad())).filter(Boolean).map(addUrl))];
  if (out.length > 50) bad();
  return out;
};

export const MAX_TORRENT_BYTES = 1024 * 1024;
/** Fichiers .torrent reçus en base64 : ≤ 5, ≤ 1 Mio, bencode (commence par `d`). Retourne [{ name, data: Buffer }]. */
export const torrentFiles = (v) => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 5) bad();
  return v.map((f) => {
    if (!f || typeof f.name !== 'string' || typeof f.dataBase64 !== 'string' || f.dataBase64.length > Math.ceil(MAX_TORRENT_BYTES * 1.4) || !/^[A-Za-z0-9+/]+=*$/.test(f.dataBase64)) bad();
    const data = Buffer.from(f.dataBase64, 'base64');
    if (!data.length || data.length > MAX_TORRENT_BYTES || data[0] !== 0x64) bad();
    const name = f.name.replace(/[^\w. -]/g, '_').slice(0, 100) || 'file';
    return { name: /\.torrent$/i.test(name) ? name : `${name}.torrent`, data };
  });
};

export const query = (v) => {
  if (v === undefined || v === null || v === '') return '';
  if (typeof v !== 'string' || v.length > 100 || CTRL.test(v)) bad();
  return v.trim();
};

export const FILTERS = ['all', 'downloading', 'seeding', 'paused', 'errored'];
export const filter = (v) => { if (v === undefined || v === null || v === '') return 'all'; if (!FILTERS.includes(v)) bad(); return v; };

export const int = (v, def, min, max) => {
  if (v === undefined || v === null || v === '') return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) bad();
  return n;
};
