import path from 'node:path';
import { mkdir, readdir, link, copyFile } from 'node:fs/promises';

/** Spécificités Windows de l'updater (le reste du code reste identique à Linux). */
export const isWin = () => process.platform === 'win32';

/** Sous Windows : `tar.exe` (bsdtar) livré avec le système, jamais un GNU tar du PATH (il lit `C:\…` comme un hôte distant). */
export const tarBin = () => (isWin() ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar');

/** Variables Windows sans lesquelles npm, node-gyp et Node lui-même (réseau, crypto) échouent. Aucun secret applicatif. */
const WIN_VARS = ['SystemRoot', 'windir', 'TEMP', 'TMP', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'ComSpec', 'PATHEXT', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS'];
export function baseEnv(extra = {}) {
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };
  if (isWin()) for (const k of WIN_VARS) if (process.env[k] !== undefined) env[k] = process.env[k];
  return Object.fromEntries(Object.entries({ ...env, ...extra }).filter(([, v]) => v !== undefined));
}

/** Options `execFile` : pas de fenêtre console ; `npm` est un `.cmd` (Node ≥ 22 refuse de le lancer sans shell, arguments fixes ici). */
export const execOpts = (opts = {}, { shell = false } = {}) => (isWin() ? { ...opts, windowsHide: true, ...(shell ? { shell: true } : {}) } : opts);

/** Copie par liens physiques (aucun espace supplémentaire), repli sur copie ; remplace `cp -al` absent de Windows. */
export async function linkTree(src, dst) {
  await mkdir(dst, { recursive: true });
  for (const e of await readdir(src, { withFileTypes: true })) {
    const s = path.join(src, e.name); const d = path.join(dst, e.name);
    if (e.isDirectory()) await linkTree(s, d);
    else if (e.isFile()) await link(s, d).catch(() => copyFile(s, d));
  }
}
