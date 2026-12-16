// Backend de test E2E : vrai serveur Fastify + Socket.io, dépôts EN MÉMOIRE (aucun MongoDB requis).
import { overridePublicKeyForTests } from '../../backend/src/licensing/publicKey.js';
import { fileURLToPath } from 'node:url';
import { buildServer } from '../../backend/src/server.js';
import { loadConfig } from '../../backend/src/config/env.js';
import { memoryRepos } from '../../backend/src/test-helpers.js';
import { createCrypto } from '../../backend/src/crypto/index.js';
import { fakeDb } from './fake-db.mjs';
import { hashPassword } from '../../backend/src/auth/password.js';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { KEY_PREFIX, b64urlEncode, signingInput } from '../../backend/src/licensing/format.js';
import { FEATURES } from '../../backend/src/licensing/editions.js';

const port = Number(process.env.E2E_BACKEND_PORT ?? 3100);
const config = loadConfig({
  JWT_SECRET: 'e2e-secret-'.padEnd(48, 'x'),
  MASTER_ENCRYPTION_KEY: 'a'.repeat(64),
  MASTER_ENCRYPTION_KEY_ID: 'k1',
  // E2E_MODULES_DIR vide → modules réels du dépôt (défaut du cœur) ; sinon modules de test.
  ...(process.env.E2E_MODULES_DIR ? { MODULES_DIR: process.env.E2E_MODULES_DIR } : process.env.E2E_REAL_MODULES ? {} : { MODULES_DIR: fileURLToPath(new URL('./fixtures/modules', import.meta.url)) }),
  MCP_API_KEY: 'e2e-mcp-root-key-0123456789-abc',
  // Les specs se connectent à répétition depuis la même IP : relève la limite de connexion (défaut de production : 10/min).
  LOGIN_RATE_LIMIT: '1000',
  LOG_LEVEL: 'warn',
  PORT: String(port),
  HOST: '127.0.0.1',
});
const repos = memoryRepos();
await repos.users.create({ email: 'admin@example.com', passwordHash: await hashPassword('e2e-password-1'), role: 'admin' });
await repos.users.create({ email: 'viewer@example.com', passwordHash: await hashPassword('e2e-password-1'), role: 'viewer' });
// Licence Enterprise éphémère (clé de test) : les scénarios e2e créent bien plus que les 5 instances de l'édition Community.
const licKeys = generateKeyPairSync('ed25519');
overridePublicKeyForTests(licKeys.publicKey.export({ type: 'spki', format: 'pem' }));
const licPayload = b64urlEncode(JSON.stringify({ licenseId: randomUUID(), licensedTo: 'E2E', tier: 'enterprise', maxInstances: -1, features: FEATURES, issuedAt: new Date().toISOString(), expiresAt: null, supportUntil: null }));
const app = await buildServer({ withDb: false, repos, ...(process.env.E2E_FAKE_DB ? { db: fakeDb() } : {}), config, crypto: createCrypto({ masterKey: config.masterKey, masterKeyId: config.masterKeyId }) });
await app.license.activate(`${KEY_PREFIX}.${licPayload}.${b64urlEncode(sign(null, signingInput(licPayload), licKeys.privateKey))}`);
await app.listen({ host: '127.0.0.1', port });
console.log(`e2e backend prêt sur ${port}`);
