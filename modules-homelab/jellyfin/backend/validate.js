// Validation stricte de toute valeur destinée à une URL / requête / corps Jellyfin (listes blanches, jamais de chemin libre).
const bad = () => { throw Object.assign(new Error('invalid_input'), { code: 'invalid_input' }); };

export const sessionId = (v) => {
  if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(v)) bad();
  return v;
};

/** Identifiant Jellyfin (GUID) avec ou sans tirets → 32 hex minuscules. */
export const guid = (v) => {
  if (typeof v !== 'string' || !/^[0-9a-fA-F]{32}$|^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$/.test(v)) bad();
  return v.replace(/-/g, '').toLowerCase();
};

/** Texte affiché au client : borné, aucun caractère de contrôle. */
export const text = (v, max = 200) => {
  if (v === undefined || v === null || v === '') return '';
  if (typeof v !== 'string' || v.length > max || /[\u0000-\u001f\u007f]/.test(v)) bad();
  return v.trim();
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
