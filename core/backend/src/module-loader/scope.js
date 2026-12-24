/**
 * Exemplaires séparés du code des modules dans un même processus. Beaucoup de modules gardent leur contexte et leur état au niveau du fichier
 * (`runtime`, `states`…) : chargés deux fois (agent satellite ET serveur maître d'un maître secondaire), ils se remplaceraient l'un l'autre.
 * Un « domaine » ajoute `?scope=<nom>` à l'URL d'entrée du module ; un crochet de résolution le propage à ses fichiers (jamais à node_modules ni au
 * cœur) : chaque domaine a donc son propre état. Aucun changement dans les modules. Sans domaine (maître ou satellite ordinaire) : rien n'est installé.
 */
import nodeModule from 'node:module';

const RE = /[?&]scope=([a-z0-9-]+)/;
let installed = false;

export const scopingSupported = () => typeof nodeModule.registerHooks === 'function'; // Node ≥ 22.15

function install() {
  if (installed) return;
  if (!scopingSupported()) throw Object.assign(new Error('Node.js 22.15 ou plus récent est requis pour un maître secondaire'), { code: 'NODE_TOO_OLD' });
  nodeModule.registerHooks({
    resolve(specifier, context, next) {
      const r = next(specifier, context);
      const m = RE.exec(context.parentURL ?? '');
      // Fichiers du module seulement : importés par chemin relatif (ou absolu) depuis un fichier du même domaine.
      if (!m || !/^(\.{0,2}\/|file:)/.test(specifier) || !r.url.startsWith('file:') || r.url.includes('/node_modules/') || RE.test(r.url)) return r;
      return { ...r, url: `${r.url}${r.url.includes('?') ? '&' : '?'}scope=${m[1]}` };
    },
  });
  installed = true;
}

/** URL d'import d'un fichier de module dans un domaine (`null` : exemplaire ordinaire). */
export function scopedUrl(href, scope) {
  if (!scope) return href;
  install();
  return `${href}?scope=${scope}`;
}
