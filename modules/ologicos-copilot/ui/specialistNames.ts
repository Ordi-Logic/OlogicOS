import i18n from 'i18next';
import type { Specialist } from './api';

/**
 * Enregistre les noms saisis par l'administrateur (spécialistes personnalisés ou intégrés renommés) dans le namespace du module :
 * tous les écrans (graphe du pipeline, éditeur, trace) continuent de lire `specialists.<id>.name` sans prop supplémentaire.
 */
export function registerSpecialistNames(list: Specialist[]) {
  for (const s of list) {
    if (!s.name) continue;
    for (const lng of ['fr', 'en'] as const) i18n.addResource(lng, 'mod:ologicos-copilot', `specialists.${s.id}.name`, s.name[lng] || s.name.fr || s.id);
  }
}

/** Nom affiché d'un spécialiste dans la langue courante (nom saisi, sinon traduction intégrée, sinon identifiant). */
export function specialistLabel(s: Pick<Specialist, 'id' | 'name'>, lang: string): string {
  const own = s.name?.[lang.startsWith('en') ? 'en' : 'fr'];
  return own || i18n.t(`specialists.${s.id}.name`, { ns: 'mod:ologicos-copilot', defaultValue: s.id });
}
