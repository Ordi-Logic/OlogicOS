import { webcrypto, X509Certificate, randomBytes } from 'node:crypto';
import * as x509 from '@peculiar/x509';

x509.cryptoProvider.set(webcrypto);

const toPem = (label, der) => `-----BEGIN ${label}-----\n${Buffer.from(der).toString('base64').match(/.{1,64}/g).join('\n')}\n-----END ${label}-----\n`;

/** Certificat auto-signé ECDSA P-256 (SAN = hôtes du site, ou `localhost`). Retourne `{ certificatePem, privateKeyPem, notAfter }`. */
export async function generateSelfSigned({ hosts = [], days = 825, now = new Date() } = {}) {
  const names = hosts.filter((h) => !h.startsWith('*.') || h.length > 2);
  const cn = (names.find((h) => !h.startsWith('*.')) ?? names[0] ?? 'localhost').slice(0, 64);
  const keys = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const alt = (names.length ? names : ['localhost']).map((h) => (/^[0-9.]+$|:/.test(h) ? { type: 'ip', value: h } : { type: 'dns', value: h }));
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: randomBytes(8).toString('hex'),
    name: `CN=${cn.replace(/[,+="\\<>#;]/g, '')}`,
    notBefore: new Date(now.getTime() - 60_000), notAfter: new Date(now.getTime() + days * 86_400_000),
    signingAlgorithm: { name: 'ECDSA', hash: 'SHA-256' }, keys,
    extensions: [
      new x509.BasicConstraintsExtension(false, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature | x509.KeyUsageFlags.keyEncipherment, true),
      new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth], false),
      new x509.SubjectAlternativeNameExtension(alt, false),
    ],
  });
  const certificatePem = cert.toString('pem');
  const privateKeyPem = toPem('PRIVATE KEY', await webcrypto.subtle.exportKey('pkcs8', keys.privateKey));
  return { certificatePem, privateKeyPem, notAfter: new Date(new X509Certificate(certificatePem).validTo).toISOString() };
}
