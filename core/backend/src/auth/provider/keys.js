import { randomUUID } from 'node:crypto';
import { generateKeyPair, exportJWK, importJWK, SignJWT } from 'jose';

/** Clé RS256 des `id_token`, distincte de JWT_SECRET. Créée au premier usage ; la partie privée est chiffrée en base. */
export const keyAad = (kid) => `idp-key:${kid}`;

export function createSigningKeys({ repo, crypto }) {
  let cache = null;
  async function load() {
    if (cache) return cache;
    let doc = await repo.active();
    if (!doc) {
      const kid = randomUUID();
      const pair = await generateKeyPair('RS256', { extractable: true, modulusLength: 2048 });
      const publicJwk = { ...(await exportJWK(pair.publicKey)), kid, alg: 'RS256', use: 'sig' };
      doc = await repo.insertActive({ kid, publicJwk, privateKey: crypto.encrypt(JSON.stringify(await exportJWK(pair.privateKey)), keyAad(kid)), createdAt: new Date() });
    }
    const privateKey = await importJWK(JSON.parse(crypto.decrypt(doc.privateKey, keyAad(doc.kid))), 'RS256');
    cache = { kid: doc.kid, publicJwk: doc.publicJwk, privateKey };
    return cache;
  }
  return {
    async jwks() { return { keys: [(await load()).publicJwk] }; },
    async sign(claims, { issuer, audience, expiresIn }) {
      const k = await load();
      return new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: k.kid, typ: 'JWT' })
        .setIssuer(issuer).setAudience(audience).setIssuedAt().setExpirationTime(expiresIn).sign(k.privateKey);
    },
  };
}
