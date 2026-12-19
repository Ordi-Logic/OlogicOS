import { DEFAULT_WORKFLOW, BUILTIN_ID, validateWorkflow } from './schema.js';
import { getWorkflow } from '../store.js';

export { workflowSettings, planRouting } from './engine.js';
export { DEFAULT_WORKFLOW, BUILTIN_ID, validateWorkflow } from './schema.js';

/**
 * Workflow d'un tour. Jamais bloquant : id absent, inconnu, dépublié, invalide ou erreur de lecture ⇒ candidat suivant, puis
 * workflow intégré (= pipeline historique). Un workflow stocké est revalidé à chaque lecture.
 */
export async function resolveWorkflow(ctx, config) {
  // Ordre : choix de la conversation (`workflowId`), puis défaut de l'instance (`instanceWorkflowId`, posé par `runs.js`), puis intégré.
  for (const id of [config?.workflowId, config?.instanceWorkflowId]) {
    if (!id) continue;
    if (id === BUILTIN_ID) return DEFAULT_WORKFLOW;
    try {
      const doc = await getWorkflow(ctx, id);
      const v = doc && doc.published !== false ? validateWorkflow(doc.workflow) : null;
      if (v?.workflow) return v.workflow;
      ctx.logger.warn({ workflowId: id }, 'Workflow co-pilote introuvable ou invalide : repli');
    } catch { /* lecture impossible : repli */ }
  }
  return DEFAULT_WORKFLOW;
}
