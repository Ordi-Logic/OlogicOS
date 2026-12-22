// Validation stricte de toute valeur destinée à une URL / requête Plex (listes blanches, jamais de chemin libre).
const bad = () => { throw Object.assign(new Error('invalid_input'), { code: 'invalid_input' }); };

export const sectionId = (v) => {
  if (v === 'all') return 'all';
  const s = String(v ?? '');
  if (!/^\d{1,9}$/.test(s)) bad();
  return s;
};

export const sessionId = (v) => {
  if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(v)) bad();
  return v;
};

/** Message affiché au client : ≤ 200 caractères, aucun caractère de contrôle. */
export const reason = (v) => {
  if (v === undefined || v === null || v === '') return '';
  if (typeof v !== 'string' || v.length > 200 || /[\u0000-\u001f\u007f]/.test(v)) bad();
  return v.trim();
};

/** Chemin de jaquette Plex : relatif, sous /library ou /photo, sans `..`, `//`, schéma ni requête. */
export const artPath = (v) => {
  if (typeof v !== 'string' || v.length > 300) bad();
  if (!/^\/(library|photo)\/[A-Za-z0-9/_.:-]+$/.test(v) || v.includes('..') || v.includes('//')) bad();
  return v;
};

export const query = (v) => {
  if (typeof v !== 'string') bad();
  const s = v.trim();
  if (!s || s.length > 100 || /[\u0000-\u001f\u007f]/.test(s)) bad();
  return s;
};

export const int = (v, def, min, max) => {
  if (v === undefined || v === null || v === '') return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) bad();
  return n;
};
