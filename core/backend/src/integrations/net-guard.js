import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';
import fs from 'node:fs/promises';
import { IntegrationError } from './errors.js';

/** Cibles toujours interdites (SSRF vers métadonnées cloud / lien-local). Le LAN reste permis : Gotify, MinIO, SMTP internes. */
// `BlockList` compare des adresses et non des chaînes : les règles IPv4 valent aussi pour leurs formes IPv6 mappées (`::ffff:a9fe:a9fe`).
const blocked = new net.BlockList();
blocked.addSubnet('169.254.0.0', 16, 'ipv4');
blocked.addAddress('0.0.0.0', 'ipv4');
blocked.addAddress('::', 'ipv6');
blocked.addSubnet('fe80::', 10, 'ipv6');
blocked.addAddress('fd00:ec2::254', 'ipv6');

export function isForbiddenAddress(addr) {
  const h = String(addr).toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '').replace(/\.$/, '');
  if (h === 'metadata.google.internal' || h === 'metadata') return true;
  const family = net.isIP(h);
  return family !== 0 && blocked.check(h, `ipv${family}`);
}

/** Valide une URL http(s) de destination : schéma, pas d'identifiants, pas de cible interdite. Retourne un code d'erreur ou null. */
export function validateHttpUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return 'url_invalid'; }
  if (!['http:', 'https:'].includes(u.protocol)) return 'url_scheme';
  if (u.username || u.password) return 'url_credentials';
  if (isForbiddenAddress(u.hostname)) return 'url_forbidden';
  return null;
}

/** Anti-rebinding : revérifie la résolution DNS juste avant l'appel. Lève INVALID_TARGET. */
export async function assertSafeHost(hostname) {
  if (isForbiddenAddress(hostname)) throw new IntegrationError('INVALID_TARGET');
  if (net.isIP(hostname.replace(/^\[|\]$/g, ''))) return;
  const addrs = await dns.lookup(hostname, { all: true }).catch(() => []);
  if (addrs.some((a) => isForbiddenAddress(a.address))) throw new IntegrationError('INVALID_TARGET');
}

/** Chemin absolu sans `..` ni octet nul. Retourne un code d'erreur ou null. */
export function validateAbsolutePath(p) {
  if (typeof p !== 'string' || !p || p.includes('\0')) return 'path_invalid';
  if (!path.isAbsolute(p) && !p.startsWith('/')) return 'path_not_absolute';
  if (p.split(/[\\/]/).includes('..')) return 'path_traversal';
  return null;
}

/** Chemin relatif logique (préfixe/dossier) : segments assainis, jamais `..`, jamais absolu. Retourne la liste de segments. */
export function safeSegments(rel) {
  const parts = String(rel ?? '').replaceAll('\\', '/').split('/').filter((s) => s && s !== '.');
  for (const s of parts) if (s === '..' || s.includes('\0') || s.length > 200) throw new IntegrationError('INVALID_INPUT');
  return parts;
}
export const safeFilename = (name) => {
  const n = String(name ?? '');
  if (!n || n === '.' || n === '..' || /[\\/\0]/.test(n) || n.length > 200) throw new IntegrationError('INVALID_INPUT');
  return n;
};

/** Résout `rel` sous `root` et refuse toute sortie (traversal ET lien symbolique). `root` doit exister. */
export async function resolveUnder(root, rel, { allowMissingLeaf = true } = {}) {
  const realRoot = await fs.realpath(root).catch(() => { throw new IntegrationError('NOT_CONFIGURED'); });
  const target = path.resolve(realRoot, ...safeSegments(rel));
  if (target !== realRoot && !target.startsWith(realRoot + path.sep)) throw new IntegrationError('INVALID_INPUT');
  // Le plus long préfixe existant doit rester sous la racine réelle (symlinks).
  let probe = target;
  for (;;) {
    try { const real = await fs.realpath(probe); if (real !== realRoot && !real.startsWith(realRoot + path.sep)) throw new IntegrationError('INVALID_INPUT'); break; }
    catch (e) { if (e instanceof IntegrationError) throw e; if (e.code !== 'ENOENT' || !allowMissingLeaf || probe === realRoot) throw e; probe = path.dirname(probe); }
  }
  return target;
}
