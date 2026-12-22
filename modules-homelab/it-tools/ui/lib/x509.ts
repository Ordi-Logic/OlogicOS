import { SubjectAlternativeNameExtension, X509Certificate } from '@peculiar/x509';
import { sha256 } from '@noble/hashes/sha2.js';
import { ToolError } from './cidr';

export interface CertInfo {
  cn: string | null; subject: string; issuer: string; sans: string[];
  notBefore: Date; notAfter: Date; daysLeft: number; serialNumber: string; fingerprint: string;
}

/** Décode chaque certificat d'un PEM (chaîne acceptée). Empreinte calculée en JS : pas de dépendance à `crypto.subtle`. */
export function inspectCertificates(text: string, now = Date.now()): CertInfo[] {
  if (/PRIVATE KEY-----/.test(text)) throw new ToolError('privateKeyPasted');
  const blocks = text.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g);
  if (!blocks) throw new ToolError('invalidCertificate');
  return blocks.slice(0, 16).map((pem) => {
    let cert: X509Certificate;
    try { cert = new X509Certificate(pem); } catch { throw new ToolError('invalidCertificate'); }
    const san = cert.getExtension(SubjectAlternativeNameExtension);
    return {
      cn: cert.subjectName.getField('CN')[0] ?? null,
      subject: cert.subject, issuer: cert.issuer,
      sans: san ? san.names.items.map((n) => `${n.type.toUpperCase()}: ${n.value}`) : [],
      notBefore: cert.notBefore, notAfter: cert.notAfter,
      daysLeft: Math.floor((cert.notAfter.getTime() - now) / 86_400_000),
      serialNumber: cert.serialNumber,
      fingerprint: Array.from(sha256(new Uint8Array(cert.rawData)), (b) => b.toString(16).padStart(2, '0').toUpperCase()).join(':'),
    };
  });
}
