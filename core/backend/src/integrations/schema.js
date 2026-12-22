import { validateHttpUrl, validateAbsolutePath } from './net-guard.js';

export const CATEGORIES = ['notification', 'email', 'storage'];
const S = (key, o = {}) => ({ key, type: 'string', ...o });
const SECRET = (key, o = {}) => ({ key, type: 'secret', ...o });
const N = (key, min, max, o = {}) => ({ key, type: 'number', min, max, ...o });
const B = (key, o = {}) => ({ key, type: 'boolean', default: false, ...o });
const SEL = (key, options, o = {}) => ({ key, type: 'select', options, ...o });
const T = (key, o = {}) => ({ key, type: 'textarea', ...o });

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const emails = (v) => String(v ?? '').split(/[,;\s]+/).filter(Boolean);
const checkEmails = (key, v, errs, { required = false } = {}) => {
  const l = emails(v);
  if (required && !l.length) errs.push(`${key}: required`);
  if (l.length > 20 || l.some((e) => !EMAIL.test(e) || e.length > 254)) errs.push(`${key}: invalid`);
};
const httpUrl = (key) => (c, errs) => { if (c[key]) { const e = validateHttpUrl(c[key]); if (e) errs.push(`${key}: ${e}`); } };
const jsonObject = (key, max) => (c, errs) => {
  if (!c[key]) return;
  try { const v = JSON.parse(c[key]); if (!v || typeof v !== 'object' || String(c[key]).length > max) errs.push(`${key}: invalid`); } catch { errs.push(`${key}: invalid_json`); }
};
const FORBIDDEN_HEADERS = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'proxy-authorization']);

/**
 * Définition déclarative des drivers : sert à la validation serveur ET au formulaire dynamique de l'UI.
 * `target: true` = champ désignant la cible : s'il change, les secrets non re-saisis sont abandonnés (jamais réutilisés vers un autre hôte).
 */
export const DRIVERS = {
  discord: { category: 'notification', fields: [SECRET('webhookUrl', { required: true })], validate: (c, e) => { if (c.webhookUrl && !/^https:\/\/([\w-]+\.)?(discord|discordapp)\.com\/api\/webhooks\//.test(c.webhookUrl) && validateHttpUrl(c.webhookUrl)) e.push('webhookUrl: invalid'); } },
  slack: { category: 'notification', fields: [SECRET('webhookUrl', { required: true })], validate: (c, e) => { if (c.webhookUrl) { const x = validateHttpUrl(c.webhookUrl); if (x) e.push(`webhookUrl: ${x}`); } } },
  gotify: { category: 'notification', fields: [S('url', { required: true, target: true }), SECRET('token', { required: true })], validate: httpUrl('url') },
  ntfy: { category: 'notification', fields: [S('url', { required: true, target: true, default: 'https://ntfy.sh' }), S('topic', { required: true, pattern: /^[A-Za-z0-9_-]{1,64}$/ }), SECRET('token')], validate: httpUrl('url') },
  telegram: { category: 'notification', fields: [SECRET('botToken', { required: true }), S('chatId', { required: true, pattern: /^-?[0-9]{1,20}$|^@[A-Za-z0-9_]{4,64}$/ }), SEL('parseMode', ['MarkdownV2', 'HTML'], { default: 'HTML' })] },
  webhook: {
    category: 'notification',
    fields: [S('url', { required: true, target: true }), SEL('method', ['POST', 'PUT'], { default: 'POST' }), SEL('authType', ['none', 'bearer', 'basic'], { default: 'none' }), SECRET('authSecret'),
      T('headers', { max: 2000 }), T('payloadTemplate', { max: 4000 })],
    validate(c, e) {
      httpUrl('url')(c, e); jsonObject('headers', 2000)(c, e); jsonObject('payloadTemplate', 4000)(c, e);
      if (c.headers) { try { for (const [k, v] of Object.entries(JSON.parse(c.headers))) if (!/^[A-Za-z0-9-]{1,64}$/.test(k) || FORBIDDEN_HEADERS.has(k.toLowerCase()) || typeof v !== 'string' || v.length > 1000) e.push('headers: invalid'); } catch { /* signalé ci-dessus */ } }
      if (c.authType && c.authType !== 'none' && !c.authSecret && !c.__hasAuthSecret) e.push('authSecret: required');
    },
  },
  'voip-ms-bridge': { category: 'notification', fields: [S('voipmsInstanceId', { required: true, max: 64 }), S('smsTo', { required: true, pattern: /^[0-9+() ,;-]{6,120}$/ }), S('toolName', { default: 'voip_ms_send_sms', pattern: /^[a-z0-9_]{3,64}$/ })] },

  smtp: {
    category: 'email',
    fields: [S('host', { required: true, target: true, max: 253 }), N('port', 1, 65535, { required: true, default: 587 }), SEL('security', ['starttls', 'tls', 'none'], { default: 'starttls' }), B('ignoreTlsErrors'),
      S('username', { max: 254 }), SECRET('password'), S('fromName', { default: 'OlogicOS', max: 100 }), S('fromAddress', { required: true, max: 254 }), S('defaultRecipients', { max: 1000 })],
    validate(c, e) { checkEmails('fromAddress', c.fromAddress, e, { required: true }); checkEmails('defaultRecipients', c.defaultRecipients, e); if (c.host && !/^[A-Za-z0-9._-]{1,253}$/.test(c.host)) e.push('host: invalid'); },
  },
  resend: {
    category: 'email',
    fields: [SECRET('apiKey', { required: true }), S('fromName', { default: 'OlogicOS', max: 100 }), S('fromAddress', { required: true, max: 254 }), S('defaultRecipients', { max: 1000 })],
    validate(c, e) { checkEmails('fromAddress', c.fromAddress, e, { required: true }); checkEmails('defaultRecipients', c.defaultRecipients, e); },
  },
  mailgun: {
    category: 'email',
    fields: [SECRET('apiKey', { required: true }), S('domain', { required: true, target: true, pattern: /^[A-Za-z0-9.-]{3,253}$/ }), SEL('apiRegion', ['us', 'eu'], { default: 'us', target: true }),
      S('fromName', { default: 'OlogicOS', max: 100 }), S('fromAddress', { required: true, max: 254 }), S('defaultRecipients', { max: 1000 })],
    validate(c, e) { checkEmails('fromAddress', c.fromAddress, e, { required: true }); checkEmails('defaultRecipients', c.defaultRecipients, e); },
  },

  gridfs: { category: 'storage', fields: [S('bucketName', { required: true, default: 'fs', pattern: /^[A-Za-z][A-Za-z0-9_]{0,59}$/ }), SECRET('mongoUri', { target: true }), S('dbName', { max: 63, pattern: /^[A-Za-z0-9_-]{1,63}$/ })], validate(c, e) { if (c.mongoUri && !/^mongodb(\+srv)?:\/\//.test(c.mongoUri)) e.push('mongoUri: invalid'); } },
  'local-fs': { category: 'storage', fields: [S('basePath', { required: true, target: true, max: 500 })], validate(c, e) { const x = c.basePath && validateAbsolutePath(c.basePath); if (x) e.push(`basePath: ${x}`); } },
  s3: {
    category: 'storage',
    fields: [S('endpoint', { target: true, max: 500 }), S('region', { required: true, default: 'us-east-1', max: 64 }), S('bucket', { required: true, pattern: /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/ }),
      S('accessKeyId', { required: true, max: 128 }), SECRET('secretAccessKey', { required: true }), B('forcePathStyle', { default: true }), S('basePrefix', { max: 300 })],
    validate: httpUrl('endpoint'),
  },
  'google-drive': {
    category: 'storage',
    fields: [SECRET('serviceAccountJson', { required: true }), S('folderId', { required: true, target: true, pattern: /^[A-Za-z0-9_-]{10,100}$/ })],
    validate(c, e) {
      if (!c.serviceAccountJson) return;
      try { const j = JSON.parse(c.serviceAccountJson); if (j.type !== 'service_account' || !j.client_email || !j.private_key) e.push('serviceAccountJson: invalid'); } catch { e.push('serviceAccountJson: invalid_json'); }
    },
  },
  sftp: {
    category: 'storage',
    fields: [S('host', { required: true, target: true, max: 253 }), N('port', 1, 65535, { default: 22 }), S('username', { required: true, max: 100 }), SECRET('password'), SECRET('privateKey'), SECRET('passphrase'),
      S('hostKeySha256', { max: 100 }), S('basePath', { required: true, default: '/', max: 500 })],
    validate(c, e) {
      if (c.host && !/^[A-Za-z0-9._:-]{1,253}$/.test(c.host)) e.push('host: invalid');
      const x = c.basePath && validateAbsolutePath(c.basePath); if (x) e.push(`basePath: ${x}`);
    },
  },
};

export const secretKeys = (driver) => DRIVERS[driver].fields.filter((f) => f.type === 'secret').map((f) => f.key);
export const targetKeys = (driver) => DRIVERS[driver].fields.filter((f) => f.target).map((f) => f.key);

/** Description publique des drivers pour le formulaire dynamique (sans fonctions ni regex natives). */
export const publicDrivers = () => Object.entries(DRIVERS).map(([driver, d]) => ({
  driver, category: d.category,
  fields: d.fields.map(({ pattern, ...f }) => ({ ...f, ...(pattern ? { pattern: pattern.source } : {}) })),
}));

/**
 * Valide `input` contre le driver. `existingSecrets` = clés de secrets déjà stockées (une valeur absente ou masquée les conserve).
 * Retourne { config, secrets, clear, errors } — `secrets` contient uniquement les NOUVELLES valeurs en clair à chiffrer.
 */
export function validateDriverConfig(driver, input, { partial = false, existingSecrets = [], mask = '********' } = {}) {
  const def = DRIVERS[driver];
  const errors = []; const config = {}; const secrets = {}; const clear = [];
  const known = new Set(def.fields.map((f) => f.key));
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { config, secrets, clear, errors: ['config: object required'] };
  for (const k of Object.keys(input)) if (!known.has(k)) errors.push(`${k}: unknown`);
  for (const f of def.fields) {
    const v = input[f.key];
    const has = v !== undefined;
    if (f.type === 'secret') {
      if (!has || v === mask) { if (!partial && f.required && !existingSecrets.includes(f.key)) errors.push(`${f.key}: required`); continue; }
      if (v === '' || v === null) { if (f.required) errors.push(`${f.key}: required`); else clear.push(f.key); continue; }
      if (typeof v !== 'string' || v.length > 20_000) { errors.push(`${f.key}: invalid`); continue; }
      secrets[f.key] = v; continue;
    }
    if (!has) { if (!partial) { if (f.default !== undefined) config[f.key] = f.default; else if (f.required) errors.push(`${f.key}: required`); } continue; }
    if (f.type === 'number') {
      if (!Number.isInteger(v) || v < f.min || v > f.max) { errors.push(`${f.key}: out_of_range`); continue; }
    } else if (f.type === 'boolean') { if (typeof v !== 'boolean') { errors.push(`${f.key}: invalid`); continue; } }
    else if (f.type === 'select') { if (!f.options.includes(v)) { errors.push(`${f.key}: invalid`); continue; } }
    else {
      if (typeof v !== 'string' || v.length > (f.max ?? 500)) { errors.push(`${f.key}: invalid`); continue; }
      if (v === '' && f.required) { errors.push(`${f.key}: required`); continue; }
      if (v !== '' && f.pattern && !f.pattern.test(v)) { errors.push(`${f.key}: invalid`); continue; }
    }
    config[f.key] = v;
  }
  return { config, secrets, clear, errors, def };
}

/** Contrôles croisés sur la configuration FINALE (config publique + secrets en clair), après fusion. */
export function crossValidate(driver, merged, { hasSecret = () => false } = {}) {
  const errors = [];
  const view = { ...merged };
  for (const k of secretKeys(driver)) if (view[k] === undefined && hasSecret(k)) view[`__has${k[0].toUpperCase()}${k.slice(1)}`] = true;
  DRIVERS[driver].validate?.(view, errors);
  return errors;
}
