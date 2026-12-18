/**
 * Certificat TLS du canal satellite. Auto-signé ECDSA P-256 généré en Node pur (aucune dépendance, pas d'openssl),
 * conservé en 0600 dans `${DATA_DIR}/secrets`, ou certificat PEM fourni par l'administrateur.
 * Le satellite épingle l'empreinte SHA-256 affichée par la console : un certificat auto-signé reste donc authentifié.
 */
import { X509Certificate, createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { writeSecretFile } from '../bootstrap/autoSecrets.js';

// --- Encodage ASN.1 DER minimal ---
const len = (n) => (n < 0x80 ? Buffer.from([n]) : n < 0x100 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 0xff]));
const tlv = (tag, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from([tag]), len(body.length), body]); };
const seq = (...p) => tlv(0x30, ...p);
const set = (...p) => tlv(0x31, ...p);
const oid = (s) => {
  const a = s.split('.').map(Number); const out = [a[0] * 40 + a[1]];
  for (const n of a.slice(2)) { const st = [n & 0x7f]; for (let v = n >> 7; v > 0; v >>= 7) st.unshift((v & 0x7f) | 0x80); out.push(...st); }
  return tlv(0x06, Buffer.from(out));
};
const utcTime = (d) => tlv(0x17, Buffer.from(d.toISOString().replace(/^\d\d(\d\d)-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d).*$/, '$1$2$3$4$5$6Z')));
const ECDSA_SHA256 = oid('1.2.840.10045.4.3.2');

const san = (hosts) => seq(...hosts.map((h) => {
  if (net.isIPv4(h)) return tlv(0x87, Buffer.from(h.split('.').map(Number)));
  if (net.isIPv6(h)) return null;
  return tlv(0x82, Buffer.from(h, 'ascii'));
}).filter(Boolean));

/** Hôtes présentés dans le SAN : nom/IP public déclaré, nom de la machine, loopback. */
export function certHosts(publicHost) {
  const set_ = new Set(['localhost', '127.0.0.1']);
  if (publicHost) set_.add(String(publicHost));
  try { set_.add(os.hostname()); } catch { /* ignoré */ }
  return [...set_].filter((h) => /^[A-Za-z0-9.-]{1,253}$/.test(h));
}

export function generateSelfSigned({ hosts, days = 3650, now = new Date() }) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const cn = seq(set(seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from('OlogicOS satellite hub')))));
  const ext = (id, critical, value) => seq(oid(id), ...(critical ? [tlv(0x01, Buffer.from([0xff]))] : []), tlv(0x04, value));
  const extensions = tlv(0xa3, seq(
    ext('2.5.29.19', true, seq(tlv(0x01, Buffer.from([0xff])))), // basicConstraints CA:TRUE (auto-signé)
    ext('2.5.29.15', true, tlv(0x03, Buffer.from([0x01, 0x86]))), // keyUsage : keyCertSign + cRLSign + digitalSignature
    ext('2.5.29.37', false, seq(oid('1.3.6.1.5.5.7.3.1'))), // extKeyUsage : serverAuth
    ext('2.5.29.17', false, san(hosts)),
  ));
  const serial = randomBytes(16); serial[0] &= 0x7f; if (serial[0] === 0) serial[0] = 1;
  const tbs = seq(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))), tlv(0x02, serial), seq(ECDSA_SHA256), cn,
    seq(utcTime(new Date(now.getTime() - 3600_000)), utcTime(new Date(now.getTime() + days * 86_400_000))),
    cn, publicKey.export({ type: 'spki', format: 'der' }), extensions,
  );
  const sig = sign('sha256', tbs, { key: privateKey, dsaEncoding: 'der' });
  const der = seq(tbs, seq(ECDSA_SHA256), tlv(0x03, Buffer.concat([Buffer.from([0]), sig])));
  const pem = `-----BEGIN CERTIFICATE-----\n${der.toString('base64').replace(/(.{64})/g, '$1\n').trim()}\n-----END CERTIFICATE-----\n`;
  return { cert: pem, key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
}

/** Empreinte au format `sha256:<hex minuscule>` (celle que l'administrateur copie dans les commandes de déploiement). */
export const fingerprintOf = (certPem) => `sha256:${createHash('sha256').update(new X509Certificate(certPem).raw).digest('hex')}`;
export const normalizeFingerprint = (v) => {
  const hex = String(v ?? '').trim().toLowerCase().replace(/^sha256[:=]?/, '').replace(/[:\s-]/g, '');
  return /^[0-9a-f]{64}$/.test(hex) ? `sha256:${hex}` : null;
};

const covers = (x, host) => !host || (net.isIP(host) ? x.checkIP(host) : x.checkHost(host)) !== undefined;

/**
 * Certificat du hub. `certPath`/`keyPath` fournis → utilisés tels quels. Sinon auto-signé, persisté sous `dataDir`
 * (en mémoire seulement si `dataDir` est nul : tests). Régénéré s'il expire dans 30 jours ou ne couvre plus l'hôte public.
 */
export function ensureSatelliteCert({ dataDir = null, certPath = '', keyPath = '', publicHost = '', now = new Date() } = {}) {
  if (certPath || keyPath) {
    if (!certPath || !keyPath) throw new Error('OLOGICOS_SATELLITE_TLS_CERT et OLOGICOS_SATELLITE_TLS_KEY vont ensemble');
    const cert = readFileSync(certPath, 'utf8'); const key = readFileSync(keyPath, 'utf8');
    createPrivateKey(key); // échoue tôt si la clé est illisible
    return { cert, key, fingerprint: fingerprintOf(cert), provided: true };
  }
  const crt = dataDir ? path.join(dataDir, 'secrets', 'satellite-tls.crt') : null;
  const keyFile = dataDir ? path.join(dataDir, 'secrets', 'satellite-tls.key') : null;
  if (crt && existsSync(crt) && existsSync(keyFile)) {
    try {
      const cert = readFileSync(crt, 'utf8'); const key = readFileSync(keyFile, 'utf8');
      const x = new X509Certificate(cert); createPrivateKey(key);
      if (new Date(x.validTo).getTime() - now.getTime() > 30 * 86_400_000 && covers(x, publicHost)) return { cert, key, fingerprint: fingerprintOf(cert), provided: false };
    } catch { /* illisible : régénéré */ }
  }
  const made = generateSelfSigned({ hosts: certHosts(publicHost), now });
  if (crt) { writeSecretFile(crt, made.cert); writeSecretFile(keyFile, made.key); }
  return { ...made, fingerprint: fingerprintOf(made.cert), provided: false };
}
