/** Façade `ctx.deployments` : le moteur de déploiement tel que le voit le catalogue d'applications (jamais de secret). */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import Ajv from 'ajv';
import { canAccessModule } from '../auth/access.js';
import { methodsOf } from './deploy.js';

const SCHEMA = new URL('../../../shared/schemas/module.schema.json', import.meta.url);
let compiled = null;
/** Valide une recette contre `definitions.deployRecipe` du schéma des manifestes. */
function schemaErrors(recipe) {
  if (!compiled) {
    const { definitions } = JSON.parse(readFileSync(SCHEMA, 'utf8'));
    compiled = new Ajv({ allErrors: true, strict: false }).compile({ definitions, $ref: '#/definitions/deployRecipe' });
  }
  if (compiled(recipe)) return [];
  // `anyOf`/`oneOf` répètent les erreurs de leurs branches : la ligne de synthèse n'aide pas.
  return compiled.errors.filter((e) => !['anyOf', 'oneOf'].includes(e.keyword) || compiled.errors.length === 1)
    .map((e) => ({ path: e.instancePath.slice(1), code: 'schema', keyword: e.keyword, detail: e.params?.additionalProperty ?? e.params?.missingProperty ?? null }));
}

export function createDeploymentsFacade({ deployer, registry }) {
  // Nom et description du manifeste (clés i18n) résolus une fois dans les locales du module.
  const texts = new Map();
  function textsOf(e) {
    if (!texts.has(e.moduleId)) {
      const out = { name: {}, description: {} };
      for (const lang of ['fr', 'en']) {
        let loc = {};
        try { loc = JSON.parse(readFileSync(path.join(e.dir, 'locales', `${lang}.json`), 'utf8')); } catch { /* repli sur la clé */ }
        for (const k of Object.keys(out)) { const v = String(e.manifest[k] ?? '').split('.').reduce((o, x) => o?.[x], loc); out[k][lang] = typeof v === 'string' ? v : e.moduleId; }
      }
      texts.set(e.moduleId, out);
    }
    return texts.get(e.moduleId);
  }
  const loaded = () => [...registry.values()].filter((e) => e.status === 'loaded' && e.manifest);
  const fields = (m) => (m.instanceConfig?.schema ?? []).map((f) => ({ key: f.key, type: f.type, required: f.required === true, secret: f.type === 'secret' || f.encrypted === true, default: f.default ?? null, options: f.options ?? null, label: f.label ?? null }));
  return {
    targets: ({ user, recipe }) => deployer.targets({ user, recipe }),
    lxcOptions: deployer.lxcOptions,
    start: (o) => deployer.start(o),
    get: deployer.get, list: deployer.list, cleanup: deployer.cleanup, onFinished: deployer.onFinished,
    methodsOf,
    canAccess: (user, moduleId) => canAccessModule(user, moduleId),
    /** Module chargé : { moduleId, version, singleton, icon, category, deploy, fields } ou `null`. */
    module(moduleId) {
      const e = registry.get(moduleId);
      if (e?.status !== 'loaded' || !e.manifest) return null;
      const m = e.manifest;
      return { moduleId: m.id, ...textsOf(e), version: m.version, singleton: m.singleton === true, icon: m.icon ?? null, category: m.category, deploy: m.deploy ?? null, fields: fields(m) };
    },
    modules: () => loaded().map((e) => e.moduleId),
    /** Aperçu { méthode → script } d'une recette valide ; secrets remplacés par `<clé>`. */
    preview: deployer.preview,
    /** Erreurs de schéma puis de stack Compose : [{ path, code, detail }] ; vide = recette exécutable. */
    validateRecipe(recipe) {
      const errors = schemaErrors(recipe);
      if (errors.length || !recipe.compose || !deployer.composeAvailable()) return errors;
      return deployer.validateCompose(recipe).map((e) => ({ path: 'compose/yaml', code: e.code, detail: typeof e.detail === 'string' || typeof e.detail === 'number' ? e.detail : e.detail?.line ?? null }));
    },
  };
}
