// Fin de `npm run build` : note quels modules (id → hash d'arbre) sont compilés dans `dist`. Le catalogue de modules compare ce fichier aux
// modules présents au démarrage et relance un build s'ils diffèrent. Écrit HORS de `dist`, qui est servi publiquement.
import { rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { hashModules } from '../../shared/lib/tree-hash.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const file = path.join(root, 'core/frontend/build-modules.json');
if (process.env.OLOGICOS_MODULES_DIR) await rm(file, { force: true }); // build de test avec d'autres modules : rien à comparer
else {
  const modules = {};
  // Même ordre que le chargeur du backend : un id présent dans deux racines vient de la première.
  for (const r of ['modules', 'modules-homelab', 'modules-pro', 'modules-enterprise']) for (const [id, h] of Object.entries(await hashModules(path.join(root, r)))) modules[id] ??= h;
  await writeFile(file, `${JSON.stringify({ modules }, null, 1)}\n`);
}
