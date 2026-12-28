import { create } from 'zustand';
import { apiFetch } from '../auth/session';

/**
 * Détecte qu'un nouveau build est servi alors que la page tourne encore sur l'ancien (mise à jour du maître,
 * modules installés). Indépendant du service worker, absent en HTTP sur une adresse IP.
 */
export const useBuild = create<{ latest: string | null }>(() => ({ latest: null }));

const RELOAD_KEY = 'ologicos.reloadedForBuild';

/** Fichiers hachés chargés par index.html ; lus à l'import, avant tout ajout dynamique de Vite dans le DOM. */
const readAssets = () => [...document.querySelectorAll('script[type="module"][src^="/assets/"], link[rel="stylesheet"][href^="/assets/"]')]
  .map((el) => el.getAttribute('src') ?? el.getAttribute('href')!);
let own = readAssets();

/** Relit le DOM : réservé aux tests. */
export function resetBuild(): void { own = readAssets(); useBuild.setState({ latest: null }); }

/** Vrai si le serveur sert un autre build que celui de la page. Un serveur injoignable ne change rien. */
export async function checkBuild(): Promise<boolean> {
  if (!own.length) return false; // `vite dev` : aucun fichier haché
  try {
    const { assets } = await apiFetch<{ assets: string[] }>('/api/build');
    if (!assets?.length) return false;
    const stale = own.some((a) => !assets.includes(a));
    useBuild.setState({ latest: stale ? assets.join(' ') : null });
    // Le nouveau service worker s'installe dès maintenant : « Recharger » l'active en une seule fois.
    if (stale) void navigator.serviceWorker?.getRegistration().then((r) => r?.update()).catch(() => {});
    return stale;
  } catch {
    return false;
  }
}

/** Fragment introuvable : recharge seulement si le build a changé, et une seule fois par build. */
export async function recoverFromMissingChunk(reload = () => window.location.reload()): Promise<void> {
  if (!(await checkBuild())) return;
  const build = useBuild.getState().latest!;
  try {
    if (sessionStorage.getItem(RELOAD_KEY) === build) return;
    sessionStorage.setItem(RELOAD_KEY, build);
  } catch {
    return; // sans mémoire, pas de garantie contre une boucle : la bannière reste proposée
  }
  reload();
}
