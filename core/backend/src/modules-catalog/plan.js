import semver from 'semver';
import { UpdaterError } from '../updater/github.js';
import { placementOf } from '../cluster/placement.js';

const lt = (a, b) => !!semver.valid(a) && !!semver.valid(b) && semver.lt(a, b);
/** Le cœur `core` est-il assez récent pour ce module ? */
export const coreOk = (m, core) => !m?.minCoreVersion || !lt(core, m.minCoreVersion);
/** Nouveau contenu publié (le hash fait foi : les versions sont rarement incrémentées), jamais un retour à une version plus ancienne. */
export const hasUpdate = (installed, available) => !!installed && !!available && installed.edition !== 'core' && installed.tree !== available.tree && !lt(available.version, installed.version);

const nameOf = (i) => String(i.name || i._id);
/** Instance placée sur plusieurs nœuds : ils divergeraient pendant un lot qui change le code de son module. */
export const isClustered = (i) => placementOf(i).nodes.length > 1;

/** Vue fusionnée des modules : présents sur le disque ∪ publiés. `instances` = [{ moduleId, … }] de toute la base. */
export function mergeCatalog({ installed, editions, instances, coreVersion, lock, registry = null }) {
  const own = new Map();
  for (const i of instances) own.set(i.moduleId, [...(own.get(i.moduleId) ?? []), i]);
  const available = new Map();
  for (const e of editions) for (const m of e.modules) if (!available.has(m.id)) available.set(m.id, { ...m, edition: e.edition, sha: e.sha });
  const rows = [];
  for (const id of [...new Set([...installed.keys(), ...available.keys()])].sort()) {
    const inst = installed.get(id) ?? null;
    let av = available.get(id) ?? null;
    if (av && inst && av.edition !== inst.edition) av = null; // même id dans une autre édition : l'installé garde la main
    const ref = av ?? inst;
    const entry = registry?.get(id);
    rows.push({
      id, edition: ref.edition, required: ref.edition === 'core', name: ref.name, description: ref.description, category: ref.category, singleton: ref.singleton,
      interactions: ref.interactions, dependencies: av?.dependencies ?? [],
      installed: inst ? { version: inst.version, tree: inst.tree, error: entry?.status === 'error' } : null,
      available: av ? { version: av.version, tree: av.tree, sha: av.sha, minCoreVersion: av.minCoreVersion } : null,
      compatible: !av || coreOk(av, coreVersion), updateAvailable: hasUpdate(inst, av), removedByAdmin: !inst && lock.removed.includes(id),
      // Module ajouté à la main, absent de tout catalogue : le retirer détruirait la seule copie.
      local: !!inst && inst.edition !== 'core' && !av && !inst.listed && !lock.modules[id], instances: own.get(id)?.length ?? 0,
      instanceNames: (own.get(id) ?? []).map(nameOf), clusterNames: (own.get(id) ?? []).filter(isClustered).map(nameOf),
    });
  }
  return rows;
}

const LISTS = ['install', 'update', 'remove'];

/** Lot { install, update, remove } → actions détaillées. Chaque action porte ses blocages ; rien n'est exécuté. */
export function buildPlan({ batch, rows }) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const ids = LISTS.flatMap((k) => batch[k] ?? []);
  if (!ids.length) throw new UpdaterError('EMPTY_BATCH', 400);
  if (new Set(ids).size !== ids.length) throw new UpdaterError('DUPLICATE_MODULE', 400);
  const actions = [];
  for (const action of LISTS) for (const id of batch[action] ?? []) {
    const r = byId.get(id);
    const blocks = [];
    if (!r) { actions.push({ id, action, blocks: ['NOT_FOUND'] }); continue; }
    if (r.required) blocks.push('MODULE_REQUIRED');
    else if (action === 'remove') {
      if (!r.installed) blocks.push('NOT_INSTALLED');
      else if (r.local) blocks.push('LOCAL_MODULE');
      if (r.instances > 0 && !r.singleton) blocks.push('HAS_INSTANCES');
    } else {
      if (!r.available) blocks.push('NOT_FOUND');
      else if (!r.compatible) blocks.push('CORE_TOO_OLD');
      if (action === 'install' && r.installed) blocks.push('ALREADY_INSTALLED');
      if (action === 'update' && !r.installed) blocks.push('NOT_INSTALLED');
      else if (action === 'update' && r.available && !r.updateAvailable) blocks.push('UP_TO_DATE');
    }
    const blockInstances = {};
    if (blocks.includes('HAS_INSTANCES')) blockInstances.HAS_INSTANCES = r.instanceNames;
    // Seul le module visé compte ; une installation ne touche aucune instance en service.
    else if (action !== 'install' && r.clusterNames.length) { blocks.push('CLUSTER_ACTIVE'); blockInstances.CLUSTER_ACTIVE = r.clusterNames; }
    actions.push({
      id, action, edition: r.edition, name: r.name, from: r.installed?.version ?? null, to: action === 'remove' ? null : r.available?.version ?? null,
      sha: r.available?.sha ?? null, tree: r.available?.tree ?? null, dependencies: action === 'remove' ? [] : r.dependencies, instances: r.instances, singleton: r.singleton,
      minCoreVersion: r.available?.minCoreVersion ?? null, blocks, blockInstances,
    });
  }
  return actions;
}
