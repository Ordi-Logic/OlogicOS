// Types d'entrées du coffre-fort : forme du `secretPayload` et validation stricte. Pur, sans E/S.
const s = (maxLength, extra = {}) => ({ type: 'string', minLength: 1, maxLength, ...extra });
const obj = (properties, required) => ({ type: 'object', additionalProperties: false, properties, required });

export const PAYLOAD_SCHEMAS = {
  username_password: obj({ username: s(256), password: s(4096) }, ['username', 'password']),
  ssh_key: obj({ username: s(256), privateKey: s(32768), publicKey: s(8192), passphrase: s(4096) }, ['username', 'privateKey']),
  api_token: obj({ token: s(16384), tokenSecret: s(16384), headerName: s(128) }, ['token']),
  snmp_v3: obj({
    username: s(256), authProtocol: { enum: ['SHA', 'SHA256', 'SHA512', 'MD5'] }, authKey: s(1024),
    privProtocol: { enum: ['AES', 'AES128', 'AES256', 'DES'] }, privKey: s(1024),
  }, ['username', 'authProtocol', 'authKey', 'privProtocol', 'privKey']),
  certificate: obj({ certificatePem: s(131072), privateKeyPem: s(65536), passphrase: s(4096) }, ['certificatePem', 'privateKeyPem']),
  secure_note: obj({ content: s(131072) }, ['content']),
};

export const CREDENTIAL_TYPES = Object.keys(PAYLOAD_SCHEMAS);

/** Clés de payload non sensibles : les seules qu'un manifeste peut mapper vers un champ de config NON secret. */
export const PUBLIC_PAYLOAD_KEYS = new Set(['username', 'publicKey', 'certificatePem', 'authProtocol', 'privProtocol', 'headerName']);

export const payloadKeysOf = (type) => Object.keys(PAYLOAD_SCHEMAS[type]?.properties ?? {});

/** Identifiant public affiché dans les listes. Jamais une valeur issue d'un champ secret. */
export function usernamePreviewOf(type, payload) {
  return ['username_password', 'ssh_key', 'snmp_v3'].includes(type) ? String(payload.username ?? '') || null : null;
}
