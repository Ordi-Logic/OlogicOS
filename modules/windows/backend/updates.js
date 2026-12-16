// Mises à jour Windows et redémarrage : recherche, installation, cache par instance et verrou d'exécution.
// Partagé par les routes, le job `updates` et les outils MCP. Les opérations ne sont liées à aucune requête :
// une coupure du navigateur ou le délai MCP ne les interrompt pas.
import { runSections } from './collector.js';
import { defineLine } from './updateFunctions.js';
import { normConfig, WinError } from './validate.js';
import { stateOf } from './state.js';

export const SCAN_TIMEOUT_MS = 5 * 60_000;
export const INSTALL_TIMEOUT_MS = 15 * 60_000;
const REBOOT_TIMEOUT_MS = 60_000;
/** Après une installation qui attend un redémarrage, le cache est périmé : nouvel essai du job après ce délai. */
const STALE_RETRY_MS = 10 * 60_000;

/** Verrous par instance. Hors de `stateOf` : un état évincé de la mémoire ne doit pas libérer une installation en cours. */
const running = new Map();
export const runningOf = (id) => running.get(id) ?? null;

async function locked(id, kind, fn) {
  if (running.has(id)) throw new WinError('UPDATE_IN_PROGRESS'); // test et prise du verrou sans await entre les deux
  running.set(id, { kind, startedAt: new Date().toISOString() });
  try { return await fn(); } finally { running.delete(id); }
}

const col = (ctx, id) => { try { return ctx.db?.forInstance(id).collection('state') ?? null; } catch { return null; } };
const empty = () => ({ checkedAt: null, attemptAt: 0, updates: [], error: null, alerting: false, stale: false, lastInstall: null });

export async function loadUpdates(ctx, id) {
  const s = stateOf(id);
  if (s.updates) return s.updates;
  let value = null;
  try { value = (await col(ctx, id)?.findOne({ key: 'updates' }))?.value ?? null; } catch { /* base indisponible */ }
  s.updates ??= { ...empty(), ...value };
  return s.updates;
}

async function save(ctx, id, patch) {
  const value = Object.assign(await loadUpdates(ctx, id), patch);
  try { await col(ctx, id)?.updateOne({ key: 'updates' }, { $set: { value, ts: new Date() } }, { upsert: true }); }
  catch (e) { ctx.logger?.warn?.({ err: e.code ?? 'db' }, 'windows: persistance des mises à jour ignorée'); }
  // Signale aux interfaces ouvertes qu'il y a du nouveau à relire.
  ctx.events.emit('windows.metrics', { updates: true }, { instanceId: id, severity: 'info' });
}

/** Exécute une des fonctions Ologic sur l'hôte. */
async function invoke(ctx, cfg, name, params, timeoutMs) {
  const section = { key: 'fn', commands: [{ name, params }], ...(cfg.transport === 'ssh' ? { prelude: defineLine(name) } : {}) };
  const { fn } = await runSections(ctx, cfg, [section], { timeoutMs });
  if (fn.errors.some((e) => /CommandNotFound/i.test(e))) throw new WinError('UPDATES_UNAVAILABLE');
  return fn;
}

function json(text) {
  try { return JSON.parse(text); } catch { throw new WinError('PROTOCOL'); }
}

const list = (v) => {
  const x = v && typeof v === 'object' && !Array.isArray(v) && 'value' in v ? v.value : v;
  return x === null || x === undefined ? [] : [].concat(x);
};

/** Sortie de Get-OlogicWindowsUpdates. PowerShell 5.1 : rien pour un tableau vide, un objet nu pour un seul élément. */
export function parseUpdates(text) {
  const t = String(text ?? '').trim();
  if (!t) return [];
  return list(json(t)).filter((u) => u && typeof u === 'object').slice(0, 500).map((u) => {
    if (typeof u.Title !== 'string') throw new WinError('PROTOCOL');
    return {
      title: u.Title.slice(0, 512),
      kb: list(u.KBArticleIDs).map(String).filter((k) => /^\d{4,10}$/.test(k)),
      severity: String(u.MsrcSeverity || 'Unspecified').slice(0, 32),
      sizeMb: Number.isFinite(Number(u.SizeMb)) ? Number(u.SizeMb) : null,
      downloaded: u.IsDownloaded === true,
      rebootRequired: u.RebootRequired === true,
    };
  });
}

function alertTransition(ctx, id, cache, updates) {
  const count = (level) => updates.filter((u) => u.severity.toLowerCase() === level).length;
  const critical = count('critical'); const important = count('important');
  const alerting = critical + important > 0;
  const opts = (severity) => ({ instanceId: id, severity, persist: true });
  if (alerting && !cache.alerting) ctx.events.emit('windows.updates.available', { critical, important, total: updates.length }, opts('warning'));
  else if (!alerting && cache.alerting) ctx.events.emit('windows.updates.cleared', { total: updates.length }, opts('info'));
  return alerting;
}

/** Recherche les mises à jour en attente. Toute erreur laisse le cache et l'alerte en l'état. */
export function scan(ctx, instance) {
  const id = instance.id;
  return locked(id, 'scan', async () => {
    const cache = await loadUpdates(ctx, id);
    cache.attemptAt = Date.now();
    let updates;
    try {
      const fn = await invoke(ctx, normConfig(instance.config), 'Get-OlogicWindowsUpdates', {}, SCAN_TIMEOUT_MS);
      // Une recherche en échec ne produit aucune sortie : sans ce test, elle se lirait « 0 mise à jour ».
      if (fn.errors.length) throw new WinError('UPDATE_SCAN_FAILED');
      updates = parseUpdates(fn.text);
    } catch (e) {
      await save(ctx, id, { error: e.code ?? 'error' });
      throw e;
    }
    await save(ctx, id, { updates, checkedAt: new Date().toISOString(), error: null, stale: false, alerting: alertTransition(ctx, id, cache, updates) });
    return cache;
  });
}

/** Erreurs qui garantissent que rien n'a démarré sur l'hôte. Toute autre coupure laisse le résultat indéterminé. */
const NOT_STARTED = new Set(['AUTH', 'AUTH_UNSUPPORTED', 'TLS', 'HOST_KEY', 'NOT_FOUND', 'INVALID_TARGET', 'invalid_target', 'invalid_auth', 'UPDATES_UNAVAILABLE']);

/** Télécharge et installe. Retourne { installed, resultCode, rebootRequired }. */
export async function install(ctx, instance, { autoReboot = false } = {}) {
  const id = instance.id;
  let rescan = false;
  try {
    return await locked(id, 'install', async () => {
      await loadUpdates(ctx, id);
      const at = () => new Date().toISOString();
      try {
        const fn = await invoke(ctx, normConfig(instance.config), 'Install-OlogicWindowsUpdates', autoReboot ? { AutoReboot: true } : {}, INSTALL_TIMEOUT_MS);
        // Avant de lire le JSON : si la recherche échoue sur l'hôte, `$null.Count` vaut 0 et la fonction annonce un succès.
        if (fn.errors.length) throw new WinError('UPDATE_INSTALL_FAILED');
        if (!fn.text.trim()) throw new WinError('UPDATE_OUTCOME_UNKNOWN');
        const r = json(fn.text);
        if (!Number.isInteger(r?.installed) || !Number.isInteger(r?.resultCode)) throw new WinError('PROTOCOL');
        const result = { installed: r.installed, resultCode: r.resultCode, rebootRequired: r.rebootRequired === true };
        rescan = !result.rebootRequired;
        await save(ctx, id, { stale: true, attemptAt: Date.now(), lastInstall: { at: at(), ...result, error: null } });
        return result;
      } catch (e) {
        const code = NOT_STARTED.has(e.code) || e.code === 'UPDATE_INSTALL_FAILED' ? e.code : 'UPDATE_OUTCOME_UNKNOWN';
        rescan = !NOT_STARTED.has(e.code);
        await save(ctx, id, { ...(rescan ? { stale: true } : {}), lastInstall: { at: at(), error: code } });
        throw new WinError(code);
      }
    });
  } finally {
    // Hors du verrou. Pas de re-scan quand un redémarrage est attendu : il bloquerait le bouton « Redémarrer ».
    if (rescan) void scan(ctx, instance).catch(() => {});
  }
}

/** Planifie le redémarrage de l'hôte (15 s). */
export function reboot(ctx, instance) {
  return locked(instance.id, 'reboot', async () => {
    const fn = await invoke(ctx, normConfig(instance.config), 'Restart-OlogicComputer', {}, REBOOT_TIMEOUT_MS);
    if (fn.errors.length || !fn.text.trim()) throw new WinError('REBOOT_FAILED');
    const r = json(fn.text);
    if (r?.scheduled !== true) throw new WinError('REBOOT_FAILED');
    return { scheduled: true, delaySec: Number(r.delaySec) || 15 };
  });
}

/** Recherche planifiée due ? */
export function isDue(cache, everyMs, now = Date.now()) {
  if (!everyMs) return false;
  return now - (cache.attemptAt || 0) >= (cache.stale ? Math.min(STALE_RETRY_MS, everyMs) : everyMs);
}

/** Vue exposée en HTTP et en MCP. */
export async function view(ctx, id) {
  const { attemptAt: _a, alerting: _b, ...pub } = await loadUpdates(ctx, id);
  return { instanceId: id, ...pub, running: runningOf(id) };
}
