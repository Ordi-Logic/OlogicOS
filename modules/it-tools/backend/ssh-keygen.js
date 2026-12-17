// Paires de clés au format OpenSSH. Génération asynchrone : en synchrone, RSA-4096 bloquerait la boucle d'événements du serveur.
import { generateKeyPair, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';

const generate = promisify(generateKeyPair);

const sshString = (data) => {
  const b = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const len = Buffer.alloc(4); len.writeUInt32BE(b.length);
  return Buffer.concat([len, b]);
};
const sshMpint = (b64url) => {
  let b = Buffer.from(b64url, 'base64url');
  while (b.length > 1 && b[0] === 0) b = b.subarray(1);
  return sshString(b[0] & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b);
};

function ed25519ToOpenssh(jwk, comment) {
  const pub = Buffer.from(jwk.x, 'base64url');
  const seed = Buffer.from(jwk.d, 'base64url');
  const pubBlob = Buffer.concat([sshString('ssh-ed25519'), sshString(pub)]);
  const check = randomBytes(4);
  let priv = Buffer.concat([check, check, sshString('ssh-ed25519'), sshString(pub), sshString(Buffer.concat([seed, pub])), sshString(comment)]);
  const pad = (8 - (priv.length % 8)) % 8;
  priv = Buffer.concat([priv, Buffer.from(Array.from({ length: pad }, (_, i) => i + 1))]);
  const count = Buffer.alloc(4); count.writeUInt32BE(1);
  const blob = Buffer.concat([Buffer.from('openssh-key-v1\0'), sshString('none'), sshString('none'), sshString(''), count, sshString(pubBlob), sshString(priv)]);
  const lines = blob.toString('base64').match(/.{1,70}/g).join('\n');
  return { privateKey: `-----BEGIN OPENSSH PRIVATE KEY-----\n${lines}\n-----END OPENSSH PRIVATE KEY-----\n`, pubBlob };
}

/** @returns {Promise<{ privateKey: string, publicKey: string }>} clé privée non chiffrée + ligne `authorized_keys`. */
export async function generateSshKeyPair(algorithm, comment) {
  if (algorithm === 'ed25519') {
    const { privateKey: key } = await generate('ed25519');
    const { privateKey, pubBlob } = ed25519ToOpenssh(key.export({ format: 'jwk' }), comment);
    return { privateKey, publicKey: `ssh-ed25519 ${pubBlob.toString('base64')} ${comment}` };
  }
  const { privateKey: key, publicKey: pub } = await generate('rsa', { modulusLength: 4096 });
  const jwk = pub.export({ format: 'jwk' });
  const blob = Buffer.concat([sshString('ssh-rsa'), sshMpint(jwk.e), sshMpint(jwk.n)]);
  return { privateKey: key.export({ type: 'pkcs1', format: 'pem' }), publicKey: `ssh-rsa ${blob.toString('base64')} ${comment}` };
}
