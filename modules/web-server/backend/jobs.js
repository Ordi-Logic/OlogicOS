import { runtime } from './state.js';

/** Toutes les 10 s : rapproche le site de sa configuration (liaison des ports, certificat), vide les statistiques, évalue la santé. */
export async function sync(instance) {
  return runtime.sync(instance);
}
