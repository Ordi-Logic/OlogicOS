// Verrouillage de session imposé par le serveur.
//  - `kiosk`  : affichage seul (dashboard) : lectures d'une liste blanche, `requireRole` comme un viewer ;
//  - `screen` : plus rien hormis déverrouiller ou se déconnecter.
export const LOCK_MODES = ['kiosk', 'screen'];
export const MAX_UNLOCK_FAILURES = 5;

const ALWAYS = new Set(['/api/auth/me', '/api/auth/unlock', '/api/auth/lock', '/api/auth/logout', '/api/auth/refresh', '/api/auth/providers']);
const READ = new Set(['GET', 'HEAD']);
const KIOSK_EXACT = new Set(['/api/system/license']);
const KIOSK_PREFIXES = ['/api/modules', '/api/instances', '/api/desktops', '/api/events'];

/** `path` = motif de route résolu (`guardPath`), jamais l'URL brute. */
export function isAllowedWhileLocked(mode, method, path) {
  // `me` : lecture seule (PATCH /api/auth/me reste refusé).
  if (path === '/api/auth/me') return READ.has(method);
  if (ALWAYS.has(path)) return true;
  if (mode !== 'kiosk' || !READ.has(method)) return false;
  return KIOSK_EXACT.has(path) || KIOSK_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));
}

/** Service : état du verrou par `sid` et notification des abonnés (sockets). */
export function createSessionLocks(repo) {
  const listeners = new Set();
  const notify = (sid, mode) => { for (const fn of listeners) { try { fn(sid, mode); } catch { /* abonné défaillant */ } } };
  return {
    onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    async modeOf(sid) { return sid ? ((await repo.get(sid))?.mode ?? null) : null; },
    async lock(sid, userId, mode, expiresAt) { await repo.set(sid, userId, mode, expiresAt); notify(sid, mode); },
    async unlock(sid) { await repo.remove(sid); notify(sid, null); },
    touch: (sid, expiresAt) => repo.touch(sid, expiresAt),
    addFailure: (sid, delta) => repo.addFailure(sid, delta),
  };
}
