import { runtime } from './state.js';

/** Toutes les 10 s : rapproche l'écoute de la configuration, vide les statistiques, évalue la santé. */
export async function sync(instance) {
  return runtime.sync(instance);
}
