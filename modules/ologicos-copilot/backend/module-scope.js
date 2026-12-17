// Modules « identifiés » dans une conversation : tous leurs outils autorisés sont chargés d'un bloc, pour que le modèle
// voie aussi l'action (appliquer les mises à jour) et pas seulement la lecture qui a lancé le sujet (lister les mises à jour).
export const MAX_MODULES = 3; // modules chargés au début d'un tour, et mémorisés dans la conversation
export const MAX_MODULE_TOOLS = 24; // au-delà, le module reste chargé outil par outil

const fold = (v) => ` ${String(v ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;

/** Modules dont une instance, l'id ou un alias est cité en mots entiers dans `text` (casse, accents et ponctuation ignorés). */
export function mentionedModules(text, instances = [], modules = []) {
  const hay = fold(text);
  if (!hay.trim()) return [];
  const has = (term) => { const t = fold(term); return t.trim().length >= 3 && hay.includes(t); };
  return [...new Set([
    ...instances.filter((i) => i.enabled !== false && (has(i.name) || has(i.hostname))).map((i) => i.moduleId),
    ...modules.filter((m) => [m.id, ...(m.aliases ?? [])].some(has)).map((m) => m.id),
  ])];
}
