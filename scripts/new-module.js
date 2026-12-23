// Crée un module à partir de modules/_template : npm run new-module <id> [-- "Nom affiché"] [--edition core|homelab|pro|enterprise]
import { cp, readdir, readFile, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ID = /^[a-z][a-z0-9-]{1,31}$/;
const RESERVED = new Set(['ologicos', 'core', 'system', 'api', 'mcp']); // mêmes ids que le chargeur de modules
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const exists = (p) => stat(p).then(() => true, () => false);
async function* walk(dir) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else yield p;
  }
}
const titleOf = (id) => id.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');

const EDITIONS = { core: 'modules', homelab: 'modules-homelab', pro: 'modules-pro', enterprise: 'modules-enterprise' };

export async function scaffold({ id, label, modulesDir = path.join(root, 'modules'), edition = 'core' }) {
  if (!EDITIONS[edition]) throw new Error(`Édition inconnue « ${edition} » : ${Object.keys(EDITIONS).join(', ')}.`);
  if (!ID.test(id)) throw new Error(`Identifiant invalide « ${id} » : minuscules, chiffres et tirets, 2 à 32 caractères, commence par une lettre.`);
  if (RESERVED.has(id)) throw new Error(`Identifiant « ${id} » réservé au cœur.`);
  const source = path.join(modulesDir, '_template');
  // Édition « core » (défaut) : dans modulesDir ; sinon dans le dossier frère modules-<édition> (même parent que modulesDir).
  const editionDir = edition === 'core' ? modulesDir : path.join(path.dirname(modulesDir), EDITIONS[edition]);
  const target = path.join(editionDir, id);
  // Dossier présent mais vide dans un dépôt à sous-modules : l'édition n'est pas initialisée, le module serait créé hors de son dépôt.
  if (edition !== 'core' && await exists(path.join(path.dirname(modulesDir), '.gitmodules')) && (await readdir(editionDir).then((l) => l.length === 0, () => false))) {
    throw new Error(`Sous-module non initialisé : git submodule update --init ${EDITIONS[edition]}`);
  }
  for (const r of Object.values(EDITIONS)) {
    if (await exists(path.join(path.dirname(modulesDir), r, id))) throw new Error(`Le module « ${id} » existe déjà.`);
  }
  if (!(await exists(source))) throw new Error(`Modèle introuvable : ${source}`);
  if (await exists(target)) throw new Error(`Le module « ${id} » existe déjà.`);

  await cp(source, target, { recursive: true, errorOnExist: true });
  const under = id.replaceAll('-', '_'); // préfixe des outils MCP : <id_avec_underscores>_<action>
  const name = label?.trim() || titleOf(id);
  for await (const file of walk(target)) {
    if (!/\.(json|js|tsx?|md)$/.test(file)) continue;
    let text = await readFile(file, 'utf8');
    text = text
      .replaceAll('mod:template', `mod:${id}`)
      .replaceAll('"id": "template"', `"id": "${id}"`)
      .replaceAll('template_', `${under}_`)
      .replaceAll(/(['"])template\./g, `$1${id}.`)
      .replaceAll('module-template', `module-${id}`)
      .replaceAll('module template', `module ${id}`)
      .replaceAll(/"(Template|Modèle)"/g, JSON.stringify(name))
      .replaceAll('"Module de référence à cloner"', '"À compléter"')
      .replaceAll('"Reference module to clone"', '"To complete"');
    await writeFile(file, text);
  }
  return { id, dir: target, tool: `${under}_get_status` };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2).filter((a) => a !== '--');
  const ei = args.indexOf('--edition');
  const edition = ei >= 0 ? args.splice(ei, 2)[1] : 'core';
  const [id, label] = args;
  if (!id) { console.error('Usage : npm run new-module <id> [-- "Nom affiché"] [--edition core|homelab|pro|enterprise]'); process.exit(2); }
  try {
    const r = await scaffold({ id, label, edition });
    console.log(`Module créé : ${path.relative(root, r.dir)}`);
    console.log('Étapes suivantes :');
    console.log(`  1. adapter ${path.relative(root, r.dir)}/module.json (schéma de config, jobs, outils MCP) et ses handlers backend/`);
    console.log(`  2. renseigner locales/fr.json et locales/en.json (aucun texte en dur)`);
    console.log('  3. npm install (rattache le workspace) · npm test · redémarrer le backend ; recompiler le frontend pour l\'UI');
  } catch (e) { console.error(`Erreur : ${e.message}`); process.exit(1); }
}
