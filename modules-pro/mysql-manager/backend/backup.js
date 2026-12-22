// Sauvegarde d'une base vers un dépôt du gestionnaire de stockage (ctx.storage). Le flux de mysqldump/mariadb-dump est écrit directement
// dans le dépôt : rien n'est conservé sur disque côté backend. Erreurs = codes uniquement, jamais de secret.
import { startDump } from './dump.js';
import { MyErr } from './validate.js';

/** Dossier de destination : absolu, sans `..`, ni NUL ni antislash. */
export function checkDir(p) {
  const s = String(p ?? '/').trim() || '/';
  if (!s.startsWith('/') || s.includes('\0') || s.includes('\\') || s.split('/').includes('..')) throw new MyErr('invalid_input', 'path');
  return s.replace(/\/+$/, '') || '/';
}

/** `storage` accepte la référence exacte ou un nom unique (le LLM passe souvent le nom affiché). */
async function resolveRef(ctx, caller, value) {
  const wanted = String(value ?? '').trim();
  if (!wanted) throw new MyErr('NO_STORAGE');
  const all = await ctx.storage.list(caller);
  if (all.some((s) => s.ref === wanted)) return wanted;
  const byName = all.filter((s) => String(s.name).toLowerCase() === wanted.toLowerCase());
  if (byName.length === 1) return byName[0].ref;
  if (byName.length > 1) throw new MyErr('invalid_input', 'storage');
  return wanted; // inconnu : open() répond NOT_FOUND
}

/**
 * Sauvegarde `database` vers `storage` (ou instance.config.backupStorage). → { storage, path, bytes, durationMs }.
 * deps : { dump } injectable pour les tests.
 */
export async function runBackup(ctx, instance, args, caller, { dump = startDump } = {}) {
  const cfg = instance.config ?? {};
  const ref = await resolveRef(ctx, caller, args.storage ?? cfg.backupStorage);
  const dir = checkDir(args.path ?? cfg.backupPath);
  const t0 = Date.now();
  const h = await ctx.storage.open(caller, ref, { write: true });
  let target = null;
  try {
    const d = await dump(cfg, { database: args.database, flavor: args.flavor });
    target = dir === '/' ? `/${d.filename}` : `${dir}/${d.filename}`;
    if (dir !== '/') await h.mkdir(dir).catch(() => {}); // dossier déjà présent : sans conséquence
    // Le flux est consommé par l'écriture ; `done` porte le code de sortie (TIMEOUT, TOO_LARGE, UNAVAILABLE…).
    const [w, done] = await Promise.allSettled([h.write(target, d.stream, { overwrite: false, signal: ctx.signal }), d.done]);
    if (done.status === 'rejected') throw done.reason; // le code du processus prime sur l'erreur de flux
    if (w.status === 'rejected') throw w.reason;
    return { storage: ref, path: target, bytes: done.value.bytes, durationMs: Date.now() - t0 };
  } catch (e) {
    if (target) await h.remove(target).catch(() => {}); // pas de fichier partiel
    throw e;
  } finally {
    await h.close().catch(() => {});
  }
}
