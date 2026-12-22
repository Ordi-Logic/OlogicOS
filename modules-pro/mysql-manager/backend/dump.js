// Export logique via `mariadb-dump` / `mysqldump` (optionnel : le binaire doit exister sur l'hôte/conteneur du backend, sinon 501 UNAVAILABLE).
// Aucun shell : `spawn` avec un tableau d'arguments ; la base est validée, le mot de passe passe par MYSQL_PWD (jamais en argv ni en log).
import { spawn as nodeSpawn, execFile } from 'node:child_process';
import { createGzip } from 'node:zlib';
import { PassThrough } from 'node:stream';
import { MyErr, checkDbName } from './validate.js';

export const DUMP_TIMEOUT_MS = 10 * 60_000;
export const DUMP_MAX_BYTES = 2 * 1024 ** 3; // 2 Gio

const found = new Map(); // binaire → présent ?
export const probeBinary = (bin, run = execFile) => new Promise((resolve) => run(bin, ['--version'], { timeout: 5000 }, (err) => resolve(!err)));
export const resetProbe = () => found.clear();

/** Choisit le binaire adapté au moteur (MariaDB : mariadb-dump puis mysqldump ; MySQL : mysqldump puis mariadb-dump). */
export async function pickBinary(flavor, probe = probeBinary) {
  const order = flavor === 'mariadb' ? ['mariadb-dump', 'mysqldump'] : ['mysqldump', 'mariadb-dump'];
  for (const bin of order) {
    if (!found.has(bin)) found.set(bin, await probe(bin));
    if (found.get(bin)) return bin;
  }
  return null;
}

/** Options TLS selon le client : MariaDB (--ssl / --skip-ssl-verify-server-cert) ou MySQL (--ssl-mode). */
export function tlsArgs(bin, cfg) {
  if (cfg.sslEnabled !== true) return [];
  const maria = bin === 'mariadb-dump';
  if (maria) return ['--ssl', ...(cfg.ignoreSslErrors === false ? ['--ssl-verify-server-cert'] : ['--skip-ssl-verify-server-cert'])];
  return [`--ssl-mode=${cfg.ignoreSslErrors === false ? 'VERIFY_CA' : 'REQUIRED'}`];
}

/**
 * Lance l'export (SQL compressé gzip). → { stream, filename, mime, done } ; `done` se résout/rejette à la fin du processus (code 0 requis).
 * deps : { spawn, probe } injectables pour les tests.
 */
export async function startDump(cfg, { database, flavor = 'mysql' }, { spawn = nodeSpawn, probe = probeBinary, timeoutMs = DUMP_TIMEOUT_MS, maxBytes = DUMP_MAX_BYTES } = {}) {
  checkDbName(database);
  const bin = await pickBinary(flavor, probe);
  if (!bin) throw new MyErr('UNAVAILABLE');
  const port = Number(cfg.port) || 3306;
  const args = [
    '--host', String(cfg.host), '--port', String(port), '--user', String(cfg.username), '--connect-timeout=8',
    '--single-transaction', '--routines', '--triggers', '--events', '--no-tablespaces', '--default-character-set=utf8mb4', ...tlsArgs(bin, cfg), '--', database,
  ];
  const env = { PATH: process.env.PATH ?? '', MYSQL_PWD: String(cfg.password ?? '') };
  const child = spawn(bin, args, { env, stdio: ['ignore', 'pipe', 'ignore'], shell: false });
  const out = new PassThrough();
  let bytes = 0; let settled = false;
  const done = new Promise((resolve, reject) => {
    const fail = (code) => { if (settled) return; settled = true; clearTimeout(timer); child.kill?.('SIGKILL'); out.destroy(new Error(code)); reject(new MyErr(code)); };
    const timer = setTimeout(() => fail('TIMEOUT'), timeoutMs);
    timer.unref?.();
    child.on('error', () => fail('UNAVAILABLE'));
    child.stdout.on('data', (b) => { bytes += b.length; if (bytes > maxBytes) fail('TOO_LARGE'); });
    child.on('close', (c) => { if (settled) return; settled = true; clearTimeout(timer); if (c === 0) resolve({ bytes }); else { out.destroy(new Error('error')); reject(new MyErr('error')); } });
  });
  done.catch(() => undefined); // l'erreur est portée par le flux ; pas de rejet non géré
  child.stdout.pipe(createGzip()).pipe(out);
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const safe = database.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64) || 'db';
  return { stream: out, filename: `${safe}-${stamp}.sql.gz`, mime: 'application/gzip', done, binary: bin };
}
