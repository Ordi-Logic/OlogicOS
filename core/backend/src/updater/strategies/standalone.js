import { MODULE_ROOT_NAMES } from '../../config/module-roots.js';
import { LEGACY_MODULES } from '../../modules-catalog/legacy.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rm, rename, cp, copyFile, chmod, readFile, readdir, stat, access, constants } from 'node:fs/promises';
import { isWin, tarBin, baseEnv, execOpts, linkTree } from './platform.js';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { isValidTag } from '../semver.js';
import { UpdaterError } from '../github.js';

const run = promisify(execFile);
const MAX_ARCHIVE = 300 * 1024 * 1024;
const HOSTS = new Set(['api.github.com', 'codeload.github.com', 'github.com', 'objects.githubusercontent.com', 'github-releases.githubusercontent.com', 'release-assets.githubusercontent.com']);
/** Variables transmises à npm : pas de secret de l'application (JWT, clé maître, jeton GitHub…). */
const buildEnv = () => baseEnv({ NODE_ENV: 'development', CI: '1', NO_COLOR: '1', npm_config_audit: 'false', npm_config_fund: 'false' });
const tail = (s, n = 800) => String(s ?? '').slice(-n);

/** Dossiers frères de la racine. `resolve` retire le `/` final (sinon ils seraient créés DANS la racine : `rename` → EINVAL). */
export const dirsFor = (rootDir) => { const r = path.resolve(rootDir); return { staging: `${r}.staging`, previous: `${r}.previous`, stateDir: `${r}.updater` }; };

/** Pré-vérifications : dossier parent inscriptible (bascule par rename), espace disque approximatif, outils présents. */
export async function preflight({ rootDir, mode }) {
  await access(path.dirname(rootDir), constants.W_OK).catch(() => { throw new UpdaterError('NOT_WRITABLE'); });
  await access(path.join(rootDir, 'package.json'), constants.R_OK).catch(() => { throw new UpdaterError('ROOT_INVALID'); });
  for (const bin of mode === 'git' ? ['git', 'tar'] : ['tar']) await run(bin === 'tar' ? tarBin() : bin, ['--version'], execOpts({ timeout: 5000 })).catch(() => { throw new UpdaterError(`MISSING_${bin.toUpperCase()}`); });
  if (isWin()) await checkWindowsRunner({ rootDir });
}

/** Marqueur du lanceur `run.cmd` (installateur Windows) qui sait se mettre en pause pendant la bascule (fichier `hold`). */
export const RUNNER_MARKER = 'ologicos-hold';
/** Sous Windows, le dossier courant ne peut pas être renommé tant que le serveur ou `cmd.exe` l'occupe : la bascule est faite par le chien de garde, serveur arrêté, lanceur en pause. */
export async function checkWindowsRunner({ rootDir }) {
  const txt = await readFile(path.join(path.dirname(rootDir), 'run.cmd'), 'utf8').catch(() => null);
  if (!txt || !txt.includes(RUNNER_MARKER)) throw new UpdaterError('WINDOWS_RUNNER_OUTDATED');
}

const hostOk = (u) => { try { const x = new URL(u); return x.protocol === 'https:' && HOSTS.has(x.hostname); } catch { return false; } };

/** Télécharge en flux (taille bornée), calcule le SHA-256 ; le jeton n'est envoyé qu'à api.github.com. */
export async function downloadFile({ url, dest, token, fetchImpl = fetch, allowAnyHost = false }) {
  if (!allowAnyHost && !hostOk(url)) throw new UpdaterError('URL_FORBIDDEN');
  const onApi = !allowAnyHost && new URL(url).hostname === 'api.github.com';
  const res = await fetchImpl(url, { redirect: 'follow', headers: { 'user-agent': 'OlogicOS-Updater', accept: 'application/octet-stream', ...(token && onApi ? { authorization: `Bearer ${token}` } : {}) }, signal: AbortSignal.timeout(10 * 60_000) });
  if (!res.ok || !res.body) throw new UpdaterError('DOWNLOAD_FAILED');
  if (!allowAnyHost && !hostOk(res.url || url)) throw new UpdaterError('URL_FORBIDDEN');
  const hash = createHash('sha256'); let size = 0;
  const body = Readable.fromWeb(res.body);
  body.on('data', (c) => { size += c.length; hash.update(c); if (size > MAX_ARCHIVE) body.destroy(new UpdaterError('TOO_LARGE')); });
  await pipeline(body, createWriteStream(dest, { mode: 0o600 }));
  return { sha256: hash.digest('hex'), size };
}

/** Cherche le SHA-256 attendu de `fileName` dans un fichier `*.sha256` / `SHA256SUMS` (formats « <hash>  <nom> » ou « <hash> » seul). */
export function expectedChecksum(text, fileName) {
  const lines = String(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const l of lines) {
    const m = /^([a-fA-F0-9]{64})\s+\*?(.+)$/.exec(l);
    if (m && path.basename(m[2]) === fileName) return m[1].toLowerCase();
  }
  const single = lines.length === 1 && /^([a-fA-F0-9]{64})$/.exec(lines[0]);
  return single ? single[1].toLowerCase() : null;
}

/** Extraction vers `dest` après contrôle du listing (aucun chemin absolu ni `..` ; `noLinks` : ni lien, ni fichier spécial). */
export async function extractArchive({ archive, dest, noLinks = false }) {
  if (noLinks) {
    const { stdout: long } = await run(tarBin(), ['-tvzf', archive], execOpts({ maxBuffer: 64 << 20, timeout: 120_000 }));
    for (const l of long.split(/\r?\n/)) if (l && !/^[-d]/.test(l)) throw new UpdaterError('ARCHIVE_UNSAFE');
  }
  const { stdout } = await run(tarBin(), ['-tzf', archive], execOpts({ maxBuffer: 64 << 20, timeout: 120_000 }));
  for (const n of stdout.split(/\r?\n/)) if (n && (n.startsWith('/') || /^[A-Za-z]:/.test(n) || n.split(/[/\\]/).includes('..'))) throw new UpdaterError('ARCHIVE_UNSAFE');
  await mkdir(dest, { recursive: true });
  await run(tarBin(), ['-xzf', archive, '-C', dest, '--strip-components=1', '--no-same-owner'], execOpts({ timeout: 300_000 }));
}

/** Métadonnées `.git` reportées dans le staging par liens physiques (repli sur copie). */
async function linkGitDir({ rootDir, staging }) {
  if (isWin()) await linkTree(path.join(rootDir, '.git'), path.join(staging, '.git'));
  else await run('cp', ['-al', path.join(rootDir, '.git'), path.join(staging, '.git')], { timeout: 120_000 }).catch(() => run('cp', ['-a', path.join(rootDir, '.git'), path.join(staging, '.git')], { timeout: 300_000 }));
}

/** Copie l'application en service dans un staging neuf (lot de modules), sans ce qui sera reconstruit (`node_modules`, `dist`) ni ce que `carryOver` reporte. */
export async function copyApp({ rootDir, staging }) {
  const skip = new Set(['.git', 'data', 'backups', path.join('core', 'frontend', 'dist')]);
  await cp(rootDir, staging, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true, filter: (src) => {
    const rel = path.relative(rootDir, src);
    return path.basename(src) !== 'node_modules' && !skip.has(rel);
  } });
  if (await stat(path.join(rootDir, '.git')).then((s) => s.isDirectory(), () => false)) await linkGitDir({ rootDir, staging });
}

/** Mode git : copie des métadonnées `.git` (hard links) puis `git fetch --tags` et `checkout -f <tag>` dans le staging. */
export async function checkoutTag({ rootDir, staging, tag }) {
  if (!isValidTag(tag)) throw new UpdaterError('TAG_INVALID');
  await mkdir(staging, { recursive: true });
  await linkGitDir({ rootDir, staging });
  const git = (args) => run('git', ['-C', staging, ...args], execOpts({ timeout: 300_000, env: baseEnv({ GIT_TERMINAL_PROMPT: '0' }) }));
  await git(['fetch', '--tags', '--force', 'origin']);
  await git(['rev-parse', '--verify', `refs/tags/${tag}`]);
  await git(['checkout', '--force', '--detach', `refs/tags/${tag}`]);
}

/** Lignes utiles d'un échec npm/tsc/vite (tsc écrit sur stdout, npm sur stderr) et module en cause, s'il est nommé. */
export function buildFailure({ stdout = '', stderr = '', message = '' }) {
  const all = `${stdout}\n${stderr}`;
  const errors = all.split(/\r?\n/).filter((l) => /error TS\d+|npm (error|ERR!)|\bError:|\berror during build/.test(l));
  const summary = errors.length ? errors.slice(0, 4).join(' | ').slice(0, 500) : tail(all.trim() || message, 500);
  const moduleId = /modules(?:-[a-z]+)?[/\\]([a-z][a-z0-9-]{1,31})[/\\]/.exec(errors.join('\n'))?.[1];
  return { summary, moduleId };
}

/**
 * Installation npm + build dans le staging ; `onLog(ligne)` reçoit un résumé tronqué. Échec → UpdaterError('BUILD_FAILED').
 * `relock` : l'ensemble des modules diffère du lockfile → `npm install` au lieu de `npm ci`. `frontend: false` (satellite) : dépendances de production seules, aucun build.
 */
export async function buildStaging({ staging, onLog, relock = false, frontend = true }) {
  const install = [relock ? 'install' : 'ci', ...(frontend ? ['--include=dev'] : ['--omit=dev'])];
  for (const [cmd, args, to] of [['npm', install, 15 * 60_000], ...(frontend ? [['npm', ['run', 'build'], 15 * 60_000]] : [])]) {
    try {
      const { stdout } = await run(cmd, args, execOpts({ cwd: staging, env: buildEnv(), timeout: to, maxBuffer: 32 << 20 }, { shell: true }));
      onLog?.(`${cmd} ${args.join(' ')} : OK — ${tail(stdout, 200).replace(/\s+/g, ' ')}`);
    } catch (e) {
      const { summary, moduleId } = buildFailure(e);
      onLog?.(`${cmd} ${args.join(' ')} : ÉCHEC — ${summary}`);
      throw Object.assign(new UpdaterError('BUILD_FAILED'), moduleId ? { moduleId } : {});
    }
  }
  if (!frontend) return;
  await run('npm', ['prune', '--omit=dev'], execOpts({ cwd: staging, env: buildEnv(), timeout: 5 * 60_000 }, { shell: true })).catch(() => onLog?.('npm prune ignoré'));
}

/** Contrôle de cohérence du staging avant bascule : manifeste, backend et frontend compilé présents. */
export async function verifyStaging({ staging, frontend = true }) {
  for (const f of ['package.json', 'core/backend/src/server.js', ...(frontend ? ['core/frontend/dist/index.html'] : [])]) await stat(path.join(staging, f)).catch(() => { throw new UpdaterError('STAGING_INCOMPLETE'); });
  return JSON.parse(await readFile(path.join(staging, 'package.json'), 'utf8')).version;
}

/** Reporte la configuration locale dans le staging : `.env`, sauvegardes et modules ajoutés localement (sauf `exclude` : modules retirés par le catalogue). */
export async function carryOver({ rootDir, staging, exclude = [] }) {
  await copyFile(path.join(rootDir, '.env'), path.join(staging, '.env')).then(() => chmod(path.join(staging, '.env'), 0o600)).catch(() => {});
  // Hard links (aucun espace supplémentaire) : l'arbre précédent conserve ses sauvegardes en cas de restauration.
  await mkdir(path.join(staging, 'backups'), { recursive: true });
  if (isWin()) await linkTree(path.join(rootDir, 'backups'), path.join(staging, 'backups')).catch(() => {});
  else await run('cp', ['-al', '--no-target-directory', path.join(rootDir, 'backups'), path.join(staging, 'backups')]).catch(() => run('cp', ['-a', '--no-target-directory', path.join(rootDir, 'backups'), path.join(staging, 'backups')])).catch(() => {});
  // Données locales (clés générées, configuration runtime, jeton d'installation) : jamais perdues par une mise à jour.
  await cp(path.join(rootDir, 'data'), path.join(staging, 'data'), { recursive: true, preserveTimestamps: true }).catch(() => {});
  // Modules ajoutés localement, dans chaque racine d'édition (modules, modules-homelab, modules-pro, modules-enterprise).
  // Un module que la release livre dans une AUTRE racine a été déplacé : l'ancienne copie n'est pas reportée.
  const shipped = new Set();
  for (const root of MODULE_ROOT_NAMES) for (const m of await readdir(path.join(staging, root)).catch(() => [])) shipped.add(m);
  for (const root of MODULE_ROOT_NAMES) {
    const local = await readdir(path.join(rootDir, root)).catch(() => []);
    for (const m of local) {
      if (shipped.has(m) || exclude.includes(m)) continue;
      // Module optionnel resté dans `modules/` (mise à jour depuis 0.18 ou antérieure) : reporté dans le dossier de son édition, sauf s'il y est déjà.
      const home = root === 'modules' && LEGACY_MODULES[m] ? `modules-${LEGACY_MODULES[m]}` : root;
      if (home !== root && (await stat(path.join(rootDir, home, m, 'module.json')).then(() => true, () => false))) continue;
      await cp(path.join(rootDir, root, m), path.join(staging, home, m), { recursive: true });
    }
  }
}

/** Bascule par `rename` : courant → .previous, staging → courant. En cas d'échec de la 2e étape, la 1re est annulée. */
export async function swap({ rootDir, staging, previous }) {
  await rm(previous, { recursive: true, force: true });
  await rename(rootDir, previous);
  try { await rename(staging, rootDir); } catch (e) { await rename(previous, rootDir); throw e; }
}
