// Sauvegarde planifiée : archive chiffrée écrite en local, envoyée vers un stockage, relue depuis ce stockage, puis rétention.
// Construit seulement sur le maître actif (buildServer) ; le minuteur s'arrête avec le serveur.
import { createReadStream, createWriteStream } from 'node:fs';
import { readdir, rm, stat } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { writeArchive, readArchive } from './archive.js';
import { BackupError } from './cipher.js';

/** Appel système : droits d'administrateur sur les stockages. */
const CALLER = Object.freeze({ role: 'admin' });
const FILE = /^ologicos-\d{8}-\d{6}\.olbk$/;
const HOUR = 3_600_000;
const TICK_MS = 5 * 60_000;
const STOP_WAIT_MS = 3_000; // sous le délai de fermeture du serveur (5 s, `bootstrap/launcher.js`)
const RETRY_MS = HOUR;
const STALE_REPEAT_MS = 24 * HOUR;

export const archiveName = (date) => `ologicos-${date.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)}.olbk`;
const code = (e) => (typeof e?.code === 'string' && /^[A-Z_]{3,40}$/.test(e.code) ? e.code : 'BACKUP_FAILED');

/**
 * @param o.state  { get(), set(patch) } : état persisté (dernière tentative, dernière réussite)
 * @param o.keys   () => { masterKey, masterKeyId, oldKeys }
 */
export function createBackupService({ db, dataDir, settings, storage, state, keys, appVersion, modules = () => [], exclude = () => new Set(), bus = null, log = console, now = () => new Date() }) {
  let running = false;
  let timer = null;
  let current = null; // sauvegarde en cours : `stop()` l'attend

  const cfg = () => settings.get().backup;
  const temp = () => path.join(dataDir, `backup-${randomBytes(6).toString('hex')}.tmp`);
  const emit = (type, severity, payload) => bus?.emit({ type, severity, persist: true, payload });

  /** Archive complète dans un fichier temporaire (0600) ; `use(file)` puis suppression. */
  async function withArchive(passphrase, date, use) {
    const file = temp();
    try {
      await writeArchive({ db, dataDir, keys: keys(), passphrase, appVersion, modules: modules(), exclude: exclude(), out: createWriteStream(file, { mode: 0o600 }), now: date });
      return await use(file);
    } finally { await rm(file, { force: true }).catch(() => {}); }
  }

  async function ensureFolder(handle, folder) {
    let p = '';
    for (const part of folder.split('/').filter(Boolean)) {
      p = p ? `${p}/${part}` : part;
      try { await handle.mkdir(p); } catch (e) { if (e.code !== 'EXISTS') throw e; }
    }
  }

  async function send() {
    const { destination, folder, retention } = cfg();
    const passphrase = settings.getBackupPassphrase();
    if (!destination || !passphrase) throw new BackupError('NOT_CONFIGURED', 409);
    const date = now();
    const name = archiveName(date);
    const target = [folder, name].filter(Boolean).join('/');
    return withArchive(passphrase, date, async (file) => {
      const { size } = await stat(file);
      const handle = await storage.open(CALLER, destination, { write: true });
      try {
        await ensureFolder(handle, folder);
        await handle.write(target, createReadStream(file), { size, overwrite: true });
        // Vérification : l'archive est relue depuis la destination et déchiffrée en entier.
        const remote = await handle.read(target);
        await readArchive(remote.stream, passphrase);
        // La rétention ne s'applique qu'après une copie vérifiée, et seulement aux fichiers nommés par ce service.
        let removed = 0;
        try {
          const old = (await handle.listAll(folder)).filter((e) => e.type === 'file' && FILE.test(e.name)).sort((a, b) => b.name.localeCompare(a.name)).slice(retention);
          for (const e of old) { await handle.remove(e.path); removed++; }
        } catch (e) { log.warn?.({ code: code(e) }, 'Sauvegarde : rétention non appliquée'); }
        return { file: name, size, removed };
      } finally { await handle.close().catch(() => {}); }
    });
  }

  async function run() {
    if (running) throw new BackupError('BACKUP_RUNNING', 409);
    running = true;
    let done;
    current = new Promise((r) => { done = r; });
    try {
      await state.set({ lastAttemptAt: now() });
      const r = await send();
      await state.set({ lastSuccessAt: now(), lastError: null, lastFile: r.file, lastSize: r.size });
      emit('core.backup.completed', 'info', { file: r.file, size: r.size });
      return r;
    } catch (e) {
      const failure = code(e);
      log.error?.({ code: failure }, 'Sauvegarde en échec');
      await state.set({ lastError: failure }).catch(() => {});
      emit('core.backup.failed', 'critical', { code: failure });
      throw e instanceof BackupError ? e : new BackupError(failure, 502);
    } finally { running = false; current = null; done(); }
  }

  /** Appelé périodiquement : lance la sauvegarde due, et alerte si la dernière réussie est trop ancienne. */
  async function tick() {
    const c = cfg();
    const s = (await state.get()) ?? {};
    const t = now().getTime();
    if (!c.enabled) { if (s.enabledAt) await state.set({ enabledAt: null }); return; }
    if (!s.enabledAt) await state.set({ enabledAt: now() });
    const due = !s.lastSuccessAt || t - s.lastSuccessAt.getTime() >= c.intervalHours * HOUR;
    const mayRetry = !s.lastAttemptAt || !s.lastError || t - s.lastAttemptAt.getTime() >= RETRY_MS;
    if (due && mayRetry && !running) await run().catch(() => {});
    const after = (await state.get()) ?? {};
    const since = (after.lastSuccessAt ?? after.enabledAt ?? now()).getTime();
    if (t - since >= 2 * c.intervalHours * HOUR && (!after.lastStaleAt || t - after.lastStaleAt.getTime() >= STALE_REPEAT_MS)) {
      await state.set({ lastStaleAt: now() });
      emit('core.backup.stale', 'critical', { since: new Date(since).toISOString() });
    }
  }

  async function status() {
    const s = (await state.get()) ?? {};
    const destinations = (await storage.list(CALLER)).filter((d) => d.access === 'write').map(({ ref, name, type, kind }) => ({ ref, name, type, kind }));
    return { running, lastAttemptAt: s.lastAttemptAt ?? null, lastSuccessAt: s.lastSuccessAt ?? null, lastError: s.lastError ?? null, lastFile: s.lastFile ?? null, lastSize: s.lastSize ?? null, destinations };
  }

  return {
    run, tick, status,
    /** Archive à télécharger, avec la phrase de passe fournie. Retourne { file, stream } ; le temporaire est supprimé après lecture. */
    async download(passphrase) {
      const date = now();
      const file = temp();
      try {
        await writeArchive({ db, dataDir, keys: keys(), passphrase, appVersion, modules: modules(), exclude: exclude(), out: createWriteStream(file, { mode: 0o600 }), now: date });
      } catch (e) { await rm(file, { force: true }).catch(() => {}); throw e; }
      const stream = createReadStream(file);
      stream.once('close', () => { void rm(file, { force: true }).catch(() => {}); });
      return { name: archiveName(date), stream, size: (await stat(file)).size };
    },
    async start() {
      // Restes d'un arrêt brutal.
      for (const f of await readdir(dataDir).catch(() => [])) if (/^(backup|restore)-[0-9a-f]+\.tmp$/.test(f)) await rm(path.join(dataDir, f), { force: true }).catch(() => {});
      timer = setInterval(() => { void tick().catch((e) => log.error?.({ code: code(e) }, 'Sauvegarde : contrôle en échec')); }, TICK_MS);
      timer.unref?.();
    },
    /** Laisse à une sauvegarde en cours un court délai pour finir (la base se ferme ensuite) ; jamais au-delà de l'arrêt du serveur. */
    async stop() {
      clearInterval(timer); timer = null;
      if (!current) return;
      let late;
      await Promise.race([current, new Promise((r) => { late = setTimeout(r, STOP_WAIT_MS); })]);
      clearTimeout(late);
    },
  };
}

export function createBackupState(db) {
  const col = db.collection('system_settings');
  return {
    get: () => col.findOne({ _id: 'backup_state' }),
    // `rev` : exigé par le validateur de la collection.
    set: (patch) => col.updateOne({ _id: 'backup_state' }, { $set: { ...patch, rev: 1 } }, { upsert: true }),
  };
}
