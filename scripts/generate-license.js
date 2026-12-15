#!/usr/bin/env node
/**
 * Outil éditeur Ordi-Logic — émission de clés de licence OlogicOS signées Ed25519 (format OLOGIC-V1.<payload>.<signature>).
 * À exécuter UNIQUEMENT sur le poste de l'éditeur : la clé privée ne doit jamais entrer dans le dépôt (secrets/ est ignoré par git).
 *
 *   Initialiser la paire de clés :
 *     node scripts/generate-license.js --init-keys [--force]
 *
 *   Générer une licence :
 *     node scripts/generate-license.js --client "Clinique Saint-Charles" --tier pro --instances 25 --months 12
 *     node scripts/generate-license.js --client "Ordi-Logic — Interne" --tier enterprise --instances -1 --perpetual
 *
 *   Options : --tier community|pro|enterprise (défaut pro) · --instances N|-1 (défaut selon l'édition)
 *             --months N | --perpetual · --support-months N (défaut = --months, ou 12 si perpétuelle)
 *             --features a,b,c (défaut selon l'édition) · --key <chemin PEM> (défaut ./secrets/ed25519-private.pem
 *             ou $OLOGIC_LICENSE_PRIVATE_KEY) · --out <fichier> (écrit aussi la clé dans un fichier, 0600)
 *
 *   Contrôle (sans clé privée) : node scripts/generate-license.js --decode <clé>
 *                                 node scripts/generate-license.js --verify <clé> --public-key <chemin PEM>
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { KEY_PREFIX, b64urlEncode, decodeUnverified, signingInput, verifyLicenseKey } from '../core/backend/src/licensing/format.js';
import { FEATURES, TIERS, TIER_DEFAULTS } from '../core/backend/src/licensing/editions.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_KEY = resolve(ROOT, 'secrets', 'ed25519-private.pem');

// `--instances -1` : parseArgs refuse une valeur commençant par « - » ; on la normalise en `--instances=-1`.
const argv = process.argv.slice(2).reduce((out, tok, i, all) => {
  if (/^-\d+$/.test(tok) && /^--[a-z-]+$/.test(all[i - 1] ?? '')) { out[out.length - 1] += `=${tok}`; return out; }
  out.push(tok); return out;
}, []);

const { values: a } = parseArgs({
  args: argv,
  options: {
    'init-keys': { type: 'boolean' }, force: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    client: { type: 'string' }, tier: { type: 'string' }, instances: { type: 'string' },
    months: { type: 'string' }, perpetual: { type: 'boolean' }, 'support-months': { type: 'string' },
    features: { type: 'string' }, key: { type: 'string' }, out: { type: 'string' },
    decode: { type: 'string' }, verify: { type: 'string' }, 'public-key': { type: 'string' },
  },
  strict: true,
});

const die = (msg) => { console.error(`Erreur : ${msg}`); process.exit(1); };
const intOpt = (v, name, { min }) => {
  if (!/^-?\d+$/.test(String(v))) die(`${name} : entier attendu`);
  const n = Number(v);
  if (n < min) die(`${name} : valeur ≥ ${min} attendue`);
  return n;
};
const addMonths = (d, m) => { const r = new Date(d); r.setUTCMonth(r.getUTCMonth() + m); return r; };

const summary = (p) => [
  `  Titulaire     : ${p.licensedTo}`,
  `  ID licence    : ${p.licenseId}`,
  `  Édition       : ${p.tier}`,
  `  Instances     : ${p.maxInstances === -1 ? 'illimité' : p.maxInstances}`,
  `  Fonctions     : ${p.features.join(', ') || '—'}`,
  `  Émise le      : ${p.issuedAt}`,
  `  Expire le     : ${p.expiresAt ?? 'perpétuelle'}`,
  `  Support jusqu'au : ${p.supportUntil ?? '—'}`,
].join('\n');

const keyPath = () => resolve(a.key ?? process.env.OLOGIC_LICENSE_PRIVATE_KEY ?? DEFAULT_KEY);

function initKeys() {
  const target = keyPath();
  const dir = dirname(target);
  if (existsSync(target) && !a.force) die(`${target} existe déjà (--force pour écraser — les licences déjà émises deviendraient invalides).`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  writeFileSync(target, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  chmodSync(target, 0o600);
  const pem = publicKey.export({ type: 'spki', format: 'pem' }).trim();
  console.log(`Clé privée écrite : ${target} (0600) — à sauvegarder HORS dépôt, ne jamais la partager.\n`);
  console.log('Clé publique à copier dans core/backend/src/licensing/publicKey.js :\n');
  console.log(`export const OFFICIAL_PUBLIC_KEY_PEM = \`${pem}\`;\n`);
}

function loadPrivateKey() {
  const path = keyPath();
  if (!existsSync(path)) die(`clé privée introuvable (${path}). Lancez d'abord --init-keys.`);
  try {
    const key = createPrivateKey(readFileSync(path));
    if (key.asymmetricKeyType !== 'ed25519') die('la clé privée doit être de type Ed25519');
    return key;
  } catch { return die('clé privée illisible (PEM PKCS#8 Ed25519 attendu)'); }
}

function generate() {
  if (!a.client?.trim()) die('--client est requis');
  const tier = a.tier ?? 'pro';
  if (!TIERS.includes(tier)) die(`--tier : ${TIERS.join(' | ')}`);
  if (a.perpetual && a.months) die('--perpetual et --months sont exclusifs');
  if (!a.perpetual && !a.months) die('--months N ou --perpetual est requis');
  const def = TIER_DEFAULTS[tier];
  const maxInstances = a.instances !== undefined ? intOpt(a.instances, '--instances', { min: -1 }) : def.maxInstances;
  if (maxInstances === 0) die('--instances : -1 (illimité) ou ≥ 1');
  const features = a.features !== undefined ? a.features.split(',').map((f) => f.trim()).filter(Boolean) : def.features;
  const unknown = features.filter((f) => !FEATURES.includes(f));
  if (unknown.length) die(`fonctionnalité(s) inconnue(s) : ${unknown.join(', ')} (valides : ${FEATURES.join(', ')})`);

  const issued = new Date();
  const months = a.perpetual ? null : intOpt(a.months, '--months', { min: 1 });
  const supportMonths = a['support-months'] !== undefined ? intOpt(a['support-months'], '--support-months', { min: 0 }) : (months ?? 12);
  const payload = {
    licenseId: randomUUID(),
    licensedTo: a.client.trim(),
    tier, maxInstances, features,
    issuedAt: issued.toISOString(),
    expiresAt: months === null ? null : addMonths(issued, months).toISOString(),
    supportUntil: addMonths(issued, supportMonths).toISOString(),
  };

  const priv = loadPrivateKey();
  const payloadB64 = b64urlEncode(JSON.stringify(payload));
  const key = `${KEY_PREFIX}.${payloadB64}.${b64urlEncode(sign(null, signingInput(payloadB64), priv))}`;
  // Auto-contrôle : la clé produite doit être acceptée par le vérificateur du produit avec la clé publique dérivée.
  try { verifyLicenseKey(key, createPublicKey(priv)); } catch { die('auto-vérification échouée (clé non émise)'); }

  console.log('Licence générée et vérifiée :\n');
  console.log(summary(payload));
  console.log(`\nClé (à copier-coller dans OlogicOS → Paramètres système → Licence & Édition) :\n\n${key}\n`);
  if (a.out) { writeFileSync(resolve(a.out), `${key}\n`, { mode: 0o600 }); console.log(`Clé écrite dans ${resolve(a.out)}`); }
}

if (a.help || Object.values(a).every((v) => v === undefined)) {
  console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0].replace(/^#!.*\n/, '').replace(/^\/\*\*\n|^ \* ?/gm, ''));
} else if (a['init-keys']) initKeys();
else if (a.decode) {
  try { console.log(`Contenu NON vérifié :\n\n${summary(decodeUnverified(a.decode))}`); } catch { die('clé illisible'); }
} else if (a.verify) {
  if (!a['public-key']) die('--public-key <chemin PEM> est requis avec --verify');
  try { console.log(`Signature valide :\n\n${summary(verifyLicenseKey(a.verify, createPublicKey(readFileSync(resolve(a['public-key'])))))}`); } catch (e) { die(`clé invalide (${e.code ?? 'ERREUR'})`); }
} else generate();
