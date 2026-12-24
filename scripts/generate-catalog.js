// Génère le catalogue de chaque dossier racine de modules : <racine>/catalog.json (id, nom, description, version, catégorie ; nom et description résolus depuis locales/{fr,en}.json car le manifeste ne porte que des clés i18n).
// Génère aussi la copie des recettes de déploiement de tous les modules livrée avec le catalogue d'applications (RECIPES_FILE) :
// une application se déploie ainsi même si son module n'est pas installé.
// Usage : npm run catalog            (écrit les fichiers)
//         npm run catalog -- --check (échoue si un catalogue est désynchronisé)
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOTS = [
  { dir: 'modules', edition: 'core' },
  { dir: 'modules-homelab', edition: 'homelab' },
  { dir: 'modules-pro', edition: 'pro' },
  { dir: 'modules-enterprise', edition: 'enterprise' },
];
export const RECIPES_FILE = path.join('modules', 'app-catalog', 'backend', 'recipes', 'modules.json');
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const LANGS = ['fr', 'en'];
const TRAEFIK_NOTE = {
  fr: 'Ses services peuvent être publiés derrière le reverse proxy Traefik.',
  en: 'Its services can be published behind the Traefik reverse proxy.',
};

/** Interactions déclarées au manifeste, plus `traefik` déduite de `exposes[]`. */
export function interactionsOf(m) {
  const list = [...(m.interactions ?? [])];
  if (m.exposes?.length && m.id !== 'traefik' && !list.some((i) => i.module === 'traefik')) list.push({ module: 'traefik', note: TRAEFIK_NOTE });
  return list.sort((a, b) => a.module.localeCompare(b.module));
}
/** Résout une clé i18n du manifeste (`module.name`) dans chaque langue : { fr, en }. Repli sur la clé si absente. */
async function localized(dir, key) {
  const out = {};
  for (const lang of LANGS) {
    const loc = await readFile(path.join(dir, 'locales', `${lang}.json`), 'utf8').then(JSON.parse, () => ({}));
    const v = key?.split('.').reduce((o, k) => o?.[k], loc);
    out[lang] = typeof v === 'string' ? v : key;
  }
  return out;
}

/** Catalogue d'une racine : tri par id, sortie déterministe (pas d'horodatage). `_template` et dossiers sans manifeste ignorés. */
export async function buildCatalog(rootPath, edition) {
  const names = (await readdir(rootPath, { withFileTypes: true }).catch(() => []))
    .filter((d) => d.isDirectory() && !d.name.startsWith('_') && !d.name.startsWith('.')).map((d) => d.name).sort();
  const modules = [];
  for (const name of names) {
    const m = await readFile(path.join(rootPath, name, 'module.json'), 'utf8').then(JSON.parse, () => null);
    if (!m) continue;
    const dir = path.join(rootPath, name);
    const pkg = await readFile(path.join(dir, 'package.json'), 'utf8').then(JSON.parse, () => null);
    modules.push({
      id: m.id ?? name,
      name: await localized(dir, m.name),
      description: await localized(dir, m.description),
      version: m.version,
      category: m.category,
      minCoreVersion: m.minCoreVersion ?? null,
      singleton: m.singleton === true,
      interactions: interactionsOf(m),
      dependencies: Object.keys(pkg?.dependencies ?? {}).sort(),
    });
  }
  return { edition, modules };
}

export const serialize = (catalog) => JSON.stringify(catalog, null, 2) + '\n';

/** Recettes `deploy` de toutes les éditions, triées par id. `null` si une édition manque : la copie serait incomplète. */
export async function buildRecipes(base = repoRoot) {
  const out = [];
  for (const { dir, edition } of ROOTS) {
    const names = (await readdir(path.join(base, dir), { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory() && !/^[_.]/.test(d.name)).map((d) => d.name);
    let seen = 0;
    for (const name of names) {
      const root = path.join(base, dir, name);
      const m = await readFile(path.join(root, 'module.json'), 'utf8').then(JSON.parse, () => null);
      if (!m) continue;
      seen++;
      if (m.deploy) out.push({ moduleId: m.id, edition, singleton: m.singleton === true, icon: m.icon ?? 'box', category: m.category, name: await localized(root, m.name), description: await localized(root, m.description), deploy: m.deploy });
    }
    if (!seen) return null;
  }
  return out.sort((a, b) => (a.moduleId < b.moduleId ? -1 : 1));
}

/** Fichiers attendus : catalogue de chaque racine et copie des recettes : [{ file, content }]. */
export async function buildAll(base = repoRoot) {
  const out = [];
  for (const { dir, edition } of ROOTS) {
    const catalog = await buildCatalog(path.join(base, dir), edition);
    if (!catalog.modules.length) continue; // édition absente (dossier manquant ou sous-module non initialisé)
    out.push({ file: path.join(base, dir, 'catalog.json'), content: serialize(catalog) });
  }
  const recipes = await buildRecipes(base);
  if (recipes) out.push({ file: path.join(base, RECIPES_FILE), content: serialize(recipes) });
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  let stale = 0;
  for (const { file, content } of await buildAll()) {
    const current = await readFile(file, 'utf8').catch(() => null);
    if (check) { if (current !== content) { stale++; console.error(`Désynchronisé : ${path.relative(repoRoot, file)}`); } continue; }
    if (current !== content) await writeFile(file, content);
    const data = JSON.parse(content);
    console.log(`${path.relative(repoRoot, file)} : ${data.modules ? `${data.modules.length} module(s)` : `${data.length} recette(s)`}`);
  }
  if (stale) { console.error('Lancez `npm run catalog`.'); process.exit(1); }
}
