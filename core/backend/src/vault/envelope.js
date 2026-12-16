// Chiffrement enveloppe : une DEK aléatoire par enregistrement chiffre le payload (AES-256-GCM) ; la clé maître ne chiffre que la DEK.
// L'AAD lie les deux chiffrés à l'id et au type de l'entrée : déplacés vers une autre entrée, ils ne s'ouvrent plus.
import { randomBytes } from 'node:crypto';
import { createCrypto } from '../crypto/index.js';

export const dekAad = (id, type) => `vault:${id}:${type}:dek`;
export const payloadAad = (id, type) => `vault:${id}:${type}:payload`;

export function seal(crypto, id, type, payload) {
  const dek = randomBytes(32).toString('hex');
  return {
    dek: crypto.encrypt(dek, dekAad(id, type)),
    data: createCrypto({ masterKey: dek, masterKeyId: 'dek' }).encrypt(JSON.stringify(payload), payloadAad(id, type)),
  };
}

export function open(crypto, id, type, sealed) {
  const dek = crypto.decrypt(sealed.dek, dekAad(id, type));
  return JSON.parse(createCrypto({ masterKey: dek, masterKeyId: 'dek' }).decrypt(sealed.data, payloadAad(id, type)));
}
