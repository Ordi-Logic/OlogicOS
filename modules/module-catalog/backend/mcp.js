const FILTER = { all: () => true, installed: (m) => !!m.installed, available: (m) => !m.installed, updates: (m) => m.updateAvailable };
const fold = (s) => String(s ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

export const createMcp = ({ moduleCatalog }) => ({
  async list({ state = 'all', query } = {}) {
    const c = await moduleCatalog.list();
    const q = fold(query);
    const modules = c.modules.filter(FILTER[state] ?? FILTER.all)
      .filter((m) => !q || fold([m.id, m.name?.fr, m.name?.en, m.description?.fr, m.description?.en].join(' ')).includes(q))
      .map((m) => ({
        id: m.id, name: m.name, description: m.description, edition: m.edition, required: m.required, installed: m.installed?.version ?? null, available: m.available?.version ?? null,
        updateAvailable: m.updateAvailable, compatible: m.compatible, minCoreVersion: m.available?.minCoreVersion ?? null, instances: m.instances, interactsWith: m.interactions.map((i) => i.module),
      }));
    return { coreVersion: c.coreVersion, blocked: c.blocked, running: c.running, sourceErrors: c.editions.filter((e) => e.error).map((e) => ({ edition: e.edition, code: e.error })), modules };
  },
  async apply({ install = [], update = [], remove = [] } = {}, { principal } = {}) {
    try {
      const { historyId } = await moduleCatalog.apply({ install, update, remove }, { actor: `mcp:${principal?.role ?? 'unknown'}` });
      return { started: true, historyId, note: 'Compilation puis redémarrage d\'OlogicOS ; vérifier ensuite avec module_catalog_list.' };
    } catch (e) { throw new Error(e.moduleId ? `${e.code} (${e.moduleId}${e.instances?.length ? ` : ${e.instances.join(', ')}` : ''})` : e.code ?? 'CATALOG_ERROR'); }
  },
});
