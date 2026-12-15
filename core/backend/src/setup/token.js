import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { writeSecretFile } from '../bootstrap/autoSecrets.js';

const sha = (s) => createHash('sha256').update(String(s)).digest();

/**
 * Jeton d'installation : tant que l'assistant n'est pas terminé, une requête NON locale doit le présenter
 * (en-tête `X-Setup-Token`). Il empêche le premier venu sur le réseau de s'approprier l'instance.
 * Source : OLOGICOS_SETUP_TOKEN, sinon `${dataDir}/secrets/setup-token` (créé au besoin, 0600).
 */
export function ensureSetupToken({ env = process.env, dataDir }) {
  if (env.OLOGICOS_SETUP_TOKEN && env.OLOGICOS_SETUP_TOKEN.length >= 12) return env.OLOGICOS_SETUP_TOKEN;
  const file = path.join(dataDir, 'secrets', 'setup-token');
  if (existsSync(file)) { const t = readFileSync(file, 'utf8').trim(); if (t.length >= 12) return t; }
  const token = randomBytes(18).toString('base64url');
  writeSecretFile(file, `${token}\n`);
  return token;
}

/** Connexion locale = adresse de bouclage ET aucun en-tête de proxy (un reverse proxy local ne doit pas contourner le jeton). */
export function isLocalRequest(req) {
  const h = req.headers ?? {};
  if (h['x-forwarded-for'] || h['x-real-ip'] || h.forwarded) return false;
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.ip) && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress ?? req.ip);
}

export function tokenMatches(expected, given) {
  return typeof given === 'string' && given.length > 0 && timingSafeEqual(sha(expected), sha(given));
}
