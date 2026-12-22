// Sauvegarde logique via `mongodump` (optionnel : le binaire doit exister sur l'hôte/conteneur du backend, sinon UNAVAILABLE).
// Aucun shell : `spawn` avec un tableau d'arguments. L'URI (qui contient le mot de passe) n'est JAMAIS passée en argv :
// elle va dans un fichier de configuration temporaire (0600, dossier 0700) supprimé dès la fin du processus.
import { spawn as nodeSpawn, execFile } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { MongoErr, withTlsParams } from './client.js';
import { checkDbName } from './validate.js';

export const DUMP_TIMEOUT_MS = 10 * 60_000;
export const DUMP_MAX_BYTES = 2 * 1024 ** 3; // 2 Gio

let available = null;
export const probeDump = (run = execFile) => new Promise((resolve) => run('mongodump', ['--version'], { timeout: 5000 }, (err) => resolve(!err)));
export const resetProbe = () => { available = null; };

/** mongodump refuse `--db` avec une base dans l'URI : on la déplace en `authSource` (sa signification pour l'authentification). */
export function splitUri(uri) {
  const m = /^(mongodb(?:\+srv)?:\/\/[^/?]*)(?:\/([^?]*))?(?:\?(.*))?$/.exec(String(uri ?? ''));
  if (!m) throw new MongoErr('invalid_input', 'uri');
  const [, head, db, query] = m;
  const q = new URLSearchParams(query ?? '');
  if (db && !q.has('authSource')) q.set('authSource', decodeURIComponent(db));
  const qs = q.toString();
  return `${head}/${qs ? `?${qs}` : ''}`;
}
const yamlStr = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** → { stream, filename, mime, done } ; `done` se résout ({ bytes }) ou rejette (code) à la fin du processus. */
export async function startDump(cfg, { database }, { spawn = nodeSpawn, probe = probeDump, timeoutMs = DUMP_TIMEOUT_MS, maxBytes = DUMP_MAX_BYTES } = {}) {
  checkDbName(database);
  if (available !== true) { available = await probe(); if (!available) { available = null; throw new MongoErr('UNAVAILABLE'); } }
  const uri = splitUri(withTlsParams(cfg.connectionUri, { tlsEnabled: cfg.tlsEnabled === true, allowInvalidCertificates: cfg.allowInvalidCertificates === true }));
  const dir = await mkdtemp(join(tmpdir(), 'ologicos-mdump-'), { mode: 0o700 });
  const cleanup = () => rm(dir, { recursive: true, force: true }).catch(() => {});
  let child;
  try {
    const conf = join(dir, 'c.yml');
    await writeFile(conf, `uri: ${yamlStr(uri)}\n`, { mode: 0o600 });
    child = spawn('mongodump', ['--config', conf, '--db', database, '--archive', '--gzip', '--quiet'], { env: { PATH: process.env.PATH ?? '' }, stdio: ['ignore', 'pipe', 'ignore'], shell: false });
  } catch (e) { await cleanup(); throw new MongoErr('UNAVAILABLE'); }
  const out = new PassThrough();
  let bytes = 0; let settled = false;
  const done = new Promise((resolve, reject) => {
    const fail = (code) => { if (settled) return; settled = true; clearTimeout(timer); child.kill?.('SIGKILL'); out.destroy(new Error(code)); cleanup(); reject(new MongoErr(code)); };
    const timer = setTimeout(() => fail('TIMEOUT'), timeoutMs);
    timer.unref?.();
    child.on('error', () => fail('UNAVAILABLE'));
    child.stdout.on('data', (b) => { bytes += b.length; if (bytes > maxBytes) fail('TOO_LARGE'); });
    child.on('close', (c) => {
      if (settled) return; settled = true; clearTimeout(timer); cleanup();
      if (c === 0) resolve({ bytes }); else { out.destroy(new Error('error')); reject(new MongoErr('error')); }
    });
  });
  done.catch(() => undefined);
  child.stdout.pipe(out);
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const safe = database.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64) || 'db';
  return { stream: out, filename: `${safe}-${stamp}.archive.gz`, mime: 'application/gzip', done };
}
