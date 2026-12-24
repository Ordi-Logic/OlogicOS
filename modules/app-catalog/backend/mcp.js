const fold = (s) => String(s ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
/** Utilisateur au nom duquel l'outil agit : il borne les cibles visibles et reçoit les secrets générés dans son coffre. */
const userOf = (p) => ({ ...(p?.userId ? { _id: p.userId } : {}), role: p?.role ?? 'viewer', allowedModules: !p?.modules || p.modules.includes('*') ? '*' : p.modules, email: p?.name ?? null });
const brief = (e) => ({ id: e.id, source: e.source, name: e.name, description: e.description, category: e.category, methods: e.methods, platforms: Object.keys(e.platforms).filter((k) => e.platforms[k]), module: e.moduleId, moduleInstalled: e.moduleLoaded, status: e.status });
const fail = (e) => { throw new Error(`${e.code ?? 'CATALOG_ERROR'}${Array.isArray(e.details) ? ` (${e.details.map((d) => (typeof d === 'string' ? d : `${d.path} ${d.code}`)).join('; ').slice(0, 300)})` : ''}`); };

export const createMcp = ({ deployments }, { catalog, service }) => ({
  async list({ query, platform } = {}, { principal } = {}) {
    const q = fold(query);
    return { apps: (await catalog.list(userOf(principal))).filter((e) => (!platform || e.platforms[platform]) && (!q || fold([e.id, e.name.fr, e.name.en, e.description.fr, e.description.en].join(' ')).includes(q))).map(brief) };
  },
  async get({ recipeId }, { principal } = {}) {
    const e = await catalog.get(recipeId, userOf(principal)).catch(fail);
    return { ...brief(e), requiresDockerSocket: e.requiresDockerSocket, canCreateInstance: e.manageable && e.moduleAllowed, params: (e.recipe.params ?? []).map(({ key, type, label, default: d, required, min, max, options, consent }) => ({ key, type, label, default: d ?? null, required: !!required, min, max, options, consent })) };
  },
  async targets({ recipeId }, { principal } = {}) {
    const user = userOf(principal);
    const e = await catalog.get(recipeId, user).catch(fail);
    // La création d'un LXC demande un mot de passe saisi par un humain : interface web uniquement.
    return { targets: (await deployments.targets({ user, recipe: e.recipe })).filter((t) => t.kind !== 'lxc') };
  },
  async deploy({ recipeId, name, kind, targetInstanceId, method, params, createInstance }, { principal } = {}) {
    if (kind === 'lxc') throw new Error('UNSUPPORTED_TARGET');
    const { deploymentId } = await service.launch({ recipeId, name, target: { kind, instanceId: targetInstanceId }, method, params, createInstance }, principal?.userId ? userOf(principal) : null).catch(fail);
    return { started: true, deploymentId, note: 'Suivre avec app_catalog_get_deployment.' };
  },
  async getDeployment({ deploymentId }, { principal } = {}) {
    const { vault, ...v } = await service.get(deploymentId, userOf(principal)).catch(fail);
    return { ...v, log: (v.log ?? []).slice(-40), secretsInVault: vault.length };
  },
});
