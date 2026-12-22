// Validation stricte de toute valeur destinée à une URL / requête / corps Immich (listes blanches, jamais de chemin libre).
const bad = () => { throw Object.assign(new Error('invalid_input'), { code: 'invalid_input' }); };
const UUID = /^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$/;

export const JOB_NAMES = [
  'thumbnailGeneration', 'metadataExtraction', 'videoConversion', 'smartSearch', 'faceDetection', 'facialRecognition',
  'duplicateDetection', 'storageTemplateMigration', 'migration', 'library', 'sidecar', 'backgroundTask', 'search', 'notifications', 'ocr',
];
export const JOB_COMMANDS = ['start', 'pause', 'resume', 'empty', 'clear-failed'];
export const SAFE_COMMANDS = ['start', 'pause', 'resume'];

export const uuid = (v) => { if (typeof v !== 'string' || !UUID.test(v)) bad(); return v.toLowerCase(); };
export const uuids = (v, max = 100) => {
  if (!Array.isArray(v) || !v.length || v.length > max) bad();
  return [...new Set(v.map(uuid))];
};
export const jobName = (v) => { if (!JOB_NAMES.includes(v)) bad(); return v; };
export const jobCommand = (v, allowed = JOB_COMMANDS) => { if (!allowed.includes(v)) bad(); return v; };

/** Texte affiché : borné, aucun caractère de contrôle. */
export const text = (v, max = 200) => {
  if (v === undefined || v === null || v === '') return '';
  if (typeof v !== 'string' || v.length > max || /[\u0000-\u001f\u007f]/.test(v)) bad();
  return v.trim();
};
export const required = (v, max) => { const s = text(v, max); if (!s) bad(); return s; };
export const email = (v) => { const s = required(v, 254); if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) bad(); return s; };
export const password = (v) => { if (typeof v !== 'string' || v.length < 8 || v.length > 256 || /[\u0000-\u001f\u007f]/.test(v)) bad(); return v; };
export const role = (v) => { if (!['editor', 'viewer'].includes(v)) bad(); return v; };
export const int = (v, def, min, max) => {
  if (v === undefined || v === null || v === '') return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) bad();
  return n;
};
export const bool = (v) => v === true;
export const invalid = bad;
