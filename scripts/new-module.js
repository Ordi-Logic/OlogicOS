// Crée un module à partir de modules/_template : npm run new-module <id> [-- "Nom affiché"]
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

export async function scaffold({ id, label, modulesDir = path.join(root, 'modules') }) {
  if (!ID.test(id)) throw new Error(`Identifiant invalide « ${id} » : minuscules, chiffres et tirets, 2 à 32 caractères, commence par une lettre.`);
  if (RESERVED.has(id)) throw new Error(`Identifiant « ${id} » réservé au cœur.`);
  const source = path.join(modulesDir, '_template');
  const target = path.join(modulesDir, id);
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
  const [id, label] = process.argv.slice(2).filter((a) => a !== '--');
  if (!id) { console.error('Usage : npm run new-module <id> [-- "Nom affiché"]'); process.exit(2); }
  try {
    const r = await scaffold({ id, label });
    console.log(`Module créé : ${path.relative(root, r.dir)}`);
    console.log('Étapes suivantes :');
    console.log(`  1. adapter modules/${id}/module.json (schéma de config, jobs, outils MCP) et ses handlers backend/`);
    console.log(`  2. renseigner locales/fr.json et locales/en.json (aucun texte en dur)`);
    console.log('  3. npm install (rattache le workspace) · npm test · redémarrer le backend ; recompiler le frontend pour l\'UI');
  } catch (e) { console.error(`Erreur : ${e.message}`); process.exit(1); }
}
