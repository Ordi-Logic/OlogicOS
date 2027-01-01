// Types d'entrées du coffre-fort : forme du `secretPayload` et validation stricte. Pur, sans E/S.
const s = (maxLength, extra = {}) => ({ type: 'string', minLength: 1, maxLength, ...extra });
const obj = (properties, required) => ({ type: 'object', additionalProperties: false, properties, required });

// TOTP (RFC 6238) : clé Base32 normalisée par `normalizeTotp`, période en secondes (5 à 300).
const TOTP = {
  totpSecret: { type: 'string', pattern: '^[A-Z2-7]{16,256}$' },
  totpAlgorithm: { enum: ['SHA1', 'SHA256', 'SHA512'] },
  totpDigits: { enum: ['6', '7', '8'] },
  totpPeriod: { type: 'string', pattern: '^([5-9]|[1-9][0-9]|[12][0-9]{2}|300)$' },
};
export const TOTP_KEYS = Object.keys(TOTP);
/** Champ `totp` d'une requête (`username_password`). */
export const TOTP_SCHEMA = obj(TOTP, ['totpSecret']);

export const PAYLOAD_SCHEMAS = {
  username_password: obj({ username: s(256), password: s(4096), ...TOTP }, ['username', 'password']),
  ssh_key: obj({ username: s(256), privateKey: s(32768), publicKey: s(8192), passphrase: s(4096) }, ['username', 'privateKey']),
  api_token: obj({ token: s(16384), tokenSecret: s(16384), headerName: s(128) }, ['token']),
  snmp_v3: obj({
    username: s(256), authProtocol: { enum: ['SHA', 'SHA256', 'SHA512', 'MD5'] }, authKey: s(1024),
    privProtocol: { enum: ['AES', 'AES128', 'AES256', 'DES'] }, privKey: s(1024),
  }, ['username', 'authProtocol', 'authKey', 'privProtocol', 'privKey']),
  certificate: obj({ certificatePem: s(131072), privateKeyPem: s(65536), passphrase: s(4096) }, ['certificatePem', 'privateKeyPem']),
  secure_note: obj({ content: s(131072) }, ['content']),
  totp: obj({ ...TOTP, account: s(256), issuer: s(128) }, ['totpSecret']),
};

export const CREDENTIAL_TYPES = Object.keys(PAYLOAD_SCHEMAS);

/** Clés de payload non sensibles : les seules qu'un manifeste peut mapper vers un champ de config NON secret. */
export const PUBLIC_PAYLOAD_KEYS = new Set(['username', 'publicKey', 'certificatePem', 'authProtocol', 'privProtocol', 'headerName']);

export const payloadKeysOf = (type) => Object.keys(PAYLOAD_SCHEMAS[type]?.properties ?? {});

/** Les services affichent la clé en minuscules et par groupes : espaces, tirets, `=` et casse sont normalisés. */
export function normalizeTotp(payload) {
  if (typeof payload?.totpSecret !== 'string') return payload;
  return { ...payload, totpSecret: payload.totpSecret.replace(/[\s-]+/g, '').replace(/=+$/, '').toUpperCase() };
}

/** Identifiant public affiché dans les listes. Jamais une valeur issue d'un champ secret. */
export function usernamePreviewOf(type, payload) {
  if (type === 'totp') return String(payload.account ?? '') || null;
  return ['username_password', 'ssh_key', 'snmp_v3'].includes(type) ? String(payload.username ?? '') || null : null;
}
