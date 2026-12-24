// Vue unifiée des recettes : modules (manifeste chargé, sinon copie livrée), intégrées, personnalisées. Droits selon l'appelant.
import { readFileSync } from 'node:fs';
import { checkRecipe } from './recipe-check.js';
import { CatalogError } from './store.js';

const load = (f) => JSON.parse(readFileSync(new URL(`./recipes/${f}`, import.meta.url), 'utf8'));
export const MODULE_RECIPES = load('modules.json');
export const BUILTIN_RECIPES = load('builtin.json');

export const slug = (s) => String(s ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'app';
const both = (t) => { const fr = String(t?.fr ?? '').trim(); const en = String(t?.en ?? '').trim(); return { fr: fr || en, en: en || fr }; };

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const LISTS = { params: isObj, generated: isObj, postDeploy: isObj, 'docker.ports': isObj, 'docker.volumes': isObj, 'docker.command': null, 'native.setup': null, 'native.services': null, 'native.apt.packages': null, 'native.apt.preInstall': null, 'native.dnf.packages': null, 'native.dnf.preInstall': null, 'windows.detect': null, 'windows.services': null, 'windows.openPorts': null, 'windows.setup': null, 'windows.installer.args': null };
const OBJECTS = ['docker', 'compose', 'native', 'windows', 'lxc', 'instanceMap', 'manual', 'docker.env', 'docker.ready', 'compose.env', 'compose.ready', 'native.apt', 'native.dnf', 'native.script', 'native.ready', 'native.instanceMap', 'windows.installer', 'windows.ready', 'windows.instanceMap'];
/** Un import peut contenir n'importe quoi : retire ce qui n'a pas la bonne nature (liste, objet), pour que vérification et éditeur puissent le lire. */
function shape(r) {
  const at = (p) => { const ks = p.split('.'); const k = ks.pop(); return [ks.reduce((o, x) => (isObj(o) ? o[x] : undefined), r), k]; };
  for (const p of OBJECTS) { const [o, k] = at(p); if (isObj(o) && k in o && !isObj(o[k])) delete o[k]; }
  for (const [p, each] of Object.entries(LISTS)) {
    const [o, k] = at(p);
    if (!isObj(o) || !(k in o)) continue;
    if (Array.isArray(o[k])) o[k] = o[k].filter(each ?? ((x) => typeof x === 'string')); else delete o[k];
  }
  for (const p of r.params ?? []) if (p.options !== undefined && !Array.isArray(p.options)) delete p.options;
  return r;
}

/** Complète la langue manquante des textes saisis et retire les blocs vides : l'éditeur n'impose qu'une langue. */
export function normalizeRecipe(recipe) {
  const r = shape(isObj(recipe) ? structuredClone(recipe) : {});
  for (const p of r.params ?? []) { p.label = both(p.label); if (p.consent) p.consent = both(p.consent); }
  if (r.manual) { r.manual = both(r.manual); if (!r.manual.fr) delete r.manual; }
  for (const k of ['params', 'generated', 'postDeploy']) if (Array.isArray(r[k]) && !r[k].length) delete r[k];
  for (const o of [r, r.native, r.windows]) if (o?.instanceMap && !Object.keys(o.instanceMap).length) delete o.instanceMap;
  for (const k of ['url', 'username']) if (r[k] === '') delete r[k];
  return r;
}

export function createCatalog({ deployments, store }) {
  const platforms = (methods) => {
    const has = (...m) => m.some((x) => methods.includes(x));
    return { docker: has('docker', 'compose'), linux: has('docker', 'compose', 'native'), lxc: has('docker', 'compose', 'native'), windows: has('windows') };
  };
  const view = (e, user) => {
    const methods = deployments.methodsOf(e.recipe);
    const mod = e.moduleId ? deployments.module(e.moduleId) : null;
    return {
      ...e, methods, platforms: platforms(methods), moduleLoaded: !!mod, moduleAllowed: !!mod && (!user || deployments.canAccess(user, e.moduleId)),
      // Une instance ne peut être créée que si le module est là et que la recette la décrit.
      manageable: !!mod && !!(e.recipe.instanceMap || e.recipe.native?.instanceMap || e.recipe.windows?.instanceMap), requiresDockerSocket: e.recipe.compose?.requiresDockerSocket === true,
    };
  };

  function moduleEntries() {
    const out = new Map(MODULE_RECIPES.map((m) => [m.moduleId, m]));
    for (const id of deployments.modules()) {
      const m = deployments.module(id);
      // Le manifeste chargé fait foi, y compris s'il ne propose plus de recette.
      if (m?.deploy) out.set(id, { ...out.get(id), ...m }); else out.delete(id);
    }
    return [...out.values()].map((m) => ({ id: `module:${m.moduleId}`, source: 'module', appId: m.moduleId, moduleId: m.moduleId, name: m.name, description: m.description, icon: m.icon ?? 'box', category: m.category ?? 'other', recipe: m.deploy, status: 'published', rev: null }));
  }
  const builtinEntries = () => BUILTIN_RECIPES.map((b) => ({ id: `builtin:${b.id}`, source: 'builtin', appId: b.id, moduleId: null, name: b.name, description: b.description, icon: b.icon, category: b.category, recipe: b.recipe, status: 'published', rev: null }));
  const customEntry = (c) => ({ id: `custom:${c.id}`, source: 'custom', appId: slug(c.name.en), moduleId: c.moduleId ?? null, name: c.name, description: c.description, icon: c.icon, category: c.category, recipe: c.recipe, status: c.status, rev: c.rev, basedOn: c.basedOn ?? null, updatedAt: c.updatedAt, updatedBy: c.updatedBy });
  const readable = (e, user) => e.status === 'published' || user?.role === 'admin';

  async function list(user) {
    const all = [...moduleEntries(), ...builtinEntries(), ...(await store.listRecipes()).map(customEntry)];
    return all.filter((e) => readable(e, user)).map((e) => view(e, user)).sort((a, b) => a.name.fr.localeCompare(b.name.fr, 'fr'));
  }
  async function get(id, user) {
    const custom = /^custom:([0-9a-f-]{36})$/.exec(String(id))?.[1];
    const raw = custom ? await store.getRecipe(custom).then((c) => c && customEntry(c)) : [...moduleEntries(), ...builtinEntries()].find((e) => e.id === id);
    if (!raw || !readable(raw, user)) throw new CatalogError('NOT_FOUND', 404);
    return view(raw, user);
  }

  /** Vérification complète d'un contenu saisi : { ok, errors, warnings, preview }. */
  function validate({ moduleId = null, recipe }) {
    const clean = normalizeRecipe(recipe ?? {});
    const errors = deployments.validateRecipe(clean);
    // Une forme invalide rendrait la vérification de cohérence trompeuse.
    const formOk = !errors.some((e) => e.code === 'schema');
    const deep = formOk ? checkRecipe(clean, { moduleId, target: moduleId ? deployments.module(moduleId) : null }) : { errors: [], warnings: [] };
    errors.push(...deep.errors);
    let preview = null;
    if (!errors.length) try { preview = deployments.preview(clean); } catch (e) { errors.push({ path: '', code: 'preview_failed', detail: e.code ?? null }); }
    return { ok: !errors.length, errors, warnings: deep.warnings, preview, recipe: clean };
  }

  /** Document enregistrable. Un brouillon peut être incomplet ; une recette publiée doit être exécutable. */
  function prepare(b) {
    const name = both(b.name);
    if (!name.fr) throw new CatalogError('NAME_REQUIRED');
    const moduleId = b.moduleId || null;
    const v = validate({ moduleId, recipe: b.recipe });
    if (b.status === 'published' && !v.ok) throw new CatalogError('RECIPE_INVALID', 400, { details: v.errors });
    return { name, description: both(b.description), icon: b.icon || 'box', category: b.category || 'custom', moduleId, status: b.status === 'published' ? 'published' : 'draft', recipe: v.recipe, ...(b.basedOn !== undefined ? { basedOn: b.basedOn } : {}) };
  }

  /** Copie de travail d'une recette existante : toujours un brouillon. */
  async function duplicate(id, user, by) {
    const e = await get(id, user);
    const name = { fr: `${e.name.fr} (copie)`.slice(0, 80), en: `${e.name.en} (copy)`.slice(0, 80) };
    // Les identifiants SSH d'une recette de module (docker-manager) restent permis là où ils vont à un champ secret.
    return store.createRecipe(prepare({ name, description: e.description, icon: e.icon, category: e.category, moduleId: e.moduleId, status: 'draft', recipe: e.recipe, basedOn: e.id }), by);
  }

  /** Options de lancement d'une recette, revérifiée si elle est personnalisée (module lié installé ou mis à jour depuis). */
  async function launchable(id, rev, user) {
    const e = await get(id, user);
    if (e.source === 'custom') {
      if (rev !== undefined && rev !== null && rev !== e.rev) throw new CatalogError('RECIPE_CHANGED', 409);
      const v = validate({ moduleId: e.moduleId, recipe: e.recipe });
      if (!v.ok) throw new CatalogError('RECIPE_INVALID', 400, { details: v.errors });
    }
    return e;
  }
  return { list, get, validate, prepare, duplicate, launchable, customEntry: (c) => view(customEntry(c), null) };
}
