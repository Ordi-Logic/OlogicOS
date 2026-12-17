import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * File d'attente disque (JSONL, 0600) des écritures de métriques d'un satellite dont le lien avec le maître est coupé.
 * Bornée en taille et en âge : au-delà, les plus anciennes sont abandonnées (une métrique vieille de plusieurs heures n'a plus de valeur).
 * Elle ne contient que des documents de métriques déjà destinés au maître, jamais de secret d'instance.
 */
export function createSpool({ file, maxBytes = 20 * 1024 * 1024, maxAgeMs = 24 * 3600_000, clock = Date.now, log = console }) {
  let draining = false;
  const lines = () => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);
  const rewrite = (rest) => {
    if (!rest.length) { try { unlinkSync(file); } catch { /* absent */ } return; }
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, `${rest.join('\n')}\n`, { mode: 0o600 });
    renameSync(tmp, file);
  };
  return {
    /** Ajoute une écriture ; retourne false si la file est pleine (l'entrée est alors abandonnée). */
    append(entry) {
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const line = JSON.stringify({ ...entry, at: clock() });
      if ((existsSync(file) ? statSync(file).size : 0) + line.length + 1 > maxBytes) { log.warn?.('File d\'écritures du satellite pleine : écriture abandonnée.'); return false; }
      appendFileSync(file, `${line}\n`, { mode: 0o600 });
      return true;
    },
    size: () => lines().length,
    /**
     * Rejoue dans l'ordre via `send(entry)` → 'ok' | 'drop' | 'retry'. S'arrête au premier 'retry' (lien de nouveau coupé) ;
     * 'drop' = refus définitif du maître (instance retirée du satellite…) : l'entrée est supprimée.
     */
    async drain(send) {
      if (draining) return 0;
      draining = true;
      let sent = 0;
      try {
        const all = lines();
        let i = 0;
        for (; i < all.length; i++) {
          let entry; try { entry = JSON.parse(all[i]); } catch { continue; }
          if (clock() - entry.at > maxAgeMs) continue;
          const r = await send(entry);
          if (r === 'retry') break;
          if (r === 'ok') sent++;
        }
        rewrite(all.slice(i));
      } finally { draining = false; }
      return sent;
    },
  };
}
