/**
 * Fenêtre « transitoire » : redémarrage de l'application, mise à jour du maître ou d'un satellite. Des cibles sont alors
 * injoignables pour des raisons attendues : le bus marque les événements (`transientUntil`), le Centre d'incidents les met en
 * sourdine jusqu'à cette échéance et les notifications `warning` ne partent pas. Rien n'est supprimé : une panne qui persiste ressort.
 */
export const DEFAULT_AFTER_MS = 5 * 60_000;

export function createTransientWindow({ startupGraceMs = 0, afterMs = DEFAULT_AFTER_MS, heldMs = 10 * 60_000, maxHoldMs = 45 * 60_000, now = Date.now } = {}) {
  const holds = new Map(); // clé (`core`, `sat:<id>`) → abandon automatique (mise à jour jamais clôturée)
  let trailing = startupGraceMs > 0 ? now() + startupGraceMs : 0;
  return {
    hold(key) { if (!holds.has(key)) holds.set(key, now() + maxHoldMs); },
    release(key) { if (holds.delete(key)) trailing = Math.max(trailing, now() + afterMs); },
    /** Échéance de la fenêtre en cours, ou null. */
    until() {
      const t = now();
      for (const [k, end] of holds) if (end <= t) holds.delete(k);
      const end = holds.size ? Math.max(trailing, t + heldMs) : trailing;
      return end > t ? new Date(end) : null;
    },
  };
}
