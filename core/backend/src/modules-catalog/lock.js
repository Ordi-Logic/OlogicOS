import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

const ID = /^[a-z][a-z0-9-]{1,31}$/;
export const lockFile = (dataDir) => path.join(dataDir, 'modules-lock.json');
export const emptyLock = () => ({ version: 1, modules: {}, removed: [] });

/**
 * État voulu des modules optionnels : `modules` = provenance de ceux installés par le catalogue, `removed` = ceux retirés par
 * l'administrateur (une mise à jour du cœur ne doit pas les ramener). La présence réelle d'un module se lit sur le disque.
 * `adoption` = 'done' : les modules livrés jusqu'en 0.22 (`legacy.js`) sont inscrits ici, ou l'installation est neuve.
 */
export function normalizeLock(raw) {
  const out = emptyLock();
  for (const [id, m] of Object.entries(raw?.modules ?? {})) {
    if (ID.test(id) && m && typeof m === 'object') out.modules[id] = { edition: String(m.edition), version: String(m.version), sha: String(m.sha), tree: String(m.tree) };
  }
  out.removed = [...new Set((Array.isArray(raw?.removed) ? raw.removed : []).filter((id) => typeof id === 'string' && ID.test(id) && !out.modules[id]))].sort();
  if (raw?.adoption === 'done') out.adoption = 'done';
  return out;
}

export async function readLock(dataDir) {
  try { return normalizeLock(JSON.parse(await readFile(lockFile(dataDir), 'utf8'))); } catch { return emptyLock(); }
}

/** Écriture atomique (fichier temporaire + rename). */
export async function writeLock(dataDir, lock) {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const file = lockFile(dataDir); const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(normalizeLock(lock), null, 2)}\n`, { mode: 0o600 });
  await rename(tmp, file);
}

/** Lock après un lot : `put` = [{ id, edition, version, sha, tree }] installés ou mis à jour, `remove` = ids retirés. */
export function nextLock(lock, { put = [], remove = [] }) {
  const next = normalizeLock(lock);
  for (const { id, ...m } of put) { next.modules[id] = m; next.removed = next.removed.filter((x) => x !== id); }
  for (const id of remove) { delete next.modules[id]; next.removed.push(id); }
  return normalizeLock(next);
}
