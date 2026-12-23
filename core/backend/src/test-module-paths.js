// Aide de tests : les modules sont répartis dans modules, modules-homelab, modules-pro, modules-enterprise.
import path from 'node:path';
import { readdirSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { MODULE_ROOT_NAMES, findModuleDir } from './config/module-roots.js';

const repo = path.resolve(import.meta.dirname, '../../..');
export const MODULE_ROOTS = MODULE_ROOT_NAMES.map((n) => path.join(repo, n)).filter((p) => existsSync(p));

/** Chemin absolu du dossier d'un module (lève si introuvable). */
export function moduleDir(id) {
  const d = findModuleDir(MODULE_ROOTS, id) ?? (id === '_template' ? path.join(repo, 'modules', '_template') : null);
  if (!d) throw new Error(`module introuvable : ${id}`);
  return d;
}
/** Vrai si le module est présent : les tests transverses qui en dépendent s'ignorent sinon. */
export const hasModule = (id) => findModuleDir(MODULE_ROOTS, id) !== null;
/** Option `{ skip }` de node:test : `false` si tous les modules cités sont présents. */
export const needs = (...ids) => { const missing = ids.filter((id) => !hasModule(id)); return { skip: missing.length ? `module absent : ${missing.join(', ')}` : false }; };
/** Vrai si les éditions optionnelles sont livrées : les décomptes globaux de manifestes n'ont de sens qu'alors. */
export const ALL_EDITIONS = ['plex', 'windows', 'ceph'].every(hasModule);
/** URL de fichier d'un chemin interne à un module, p. ex. moduleUrl('plex', 'module.json'). */
export const moduleUrl = (id, rel = '') => pathToFileURL(path.join(moduleDir(id), rel));
/** Tous les dossiers de modules réels (hors `_template`) : [{ id, dir }]. */
export function listModuleDirs() {
  return MODULE_ROOTS.flatMap((r) => readdirSync(r, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('_') && !d.name.startsWith('.') && existsSync(path.join(r, d.name, 'module.json')))
    .map((d) => ({ id: d.name, dir: path.join(r, d.name) })));
}
