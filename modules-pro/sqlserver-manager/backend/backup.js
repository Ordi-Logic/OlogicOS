// Sauvegarde native `BACKUP DATABASE … TO DISK` : le fichier .bak est écrit LOCALEMENT sur le serveur SQL (jamais copié vers le stockage
// du système : SQL Server n'expose pas le flux). Nom de base résolu dans le catalogue puis quoté ; chemin passé en paramètre (jamais interpolé).
import { run, rowsOf } from './client.js';
import { resolveDatabase } from './maintenance.js';
import { SqlErr, quoteIdent } from './validate.js';

export const BACKUP_TIMEOUT_MS = 900_000;
const ABS = /^(?:[A-Za-z]:[\\/]|\\\\|\/)/; // lecteur Windows, UNC ou chemin POSIX (SQL Server sur Linux)

/** Dossier côté serveur SQL : absolu, sans `..`, NUL ni caractère de contrôle. */
export function checkServerDir(p) {
  const s = String(p ?? '').trim();
  if (!s || s.length > 200 || !ABS.test(s) || /[\0-\x1f]/.test(s) || s.split(/[\\/]/).includes('..')) throw new SqlErr('invalid_input', 'path');
  return s.replace(/[\\/]+$/, '') || s.slice(0, 1);
}
const sepOf = (dir) => (/^[A-Za-z]:|^\\\\|\\/.test(dir) ? '\\' : '/');

export async function runBackup(ctx, cfg, { database, path }) {
  const db = await resolveDatabase(ctx, cfg, database);
  const t0 = Date.now();
  return run(ctx, cfg, async ({ query }) => {
    let dir = path ?? cfg.backupPath;
    if (!dir) dir = rowsOf(await query(`SELECT CONVERT(nvarchar(4000), SERVERPROPERTY('InstanceDefaultBackupPath')) AS p`))[0]?.p;
    dir = checkServerDir(dir);
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const file = `${db.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64) || 'db'}-${stamp}.bak`;
    const target = `${dir}${sepOf(dir)}${file}`;
    // WITH INIT sur un nom horodaté neuf ; CHECKSUM détecte la corruption de pages à la sauvegarde.
    await query(`BACKUP DATABASE ${quoteIdent(db)} TO DISK = @target WITH INIT, CHECKSUM, NAME = @label`, { target, label: `ologicos ${db}`.slice(0, 120) }, { timeoutMs: BACKUP_TIMEOUT_MS });
    return { path: target, location: 'sql-server-local', durationMs: Date.now() - t0 };
  }, { database: 'master' });
}
