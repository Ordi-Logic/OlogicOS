import { apiFetch, onBeforeLogout } from '../auth/session';

/** Compte pour lequel cet appareil a été abonné : les autres comptes n'héritent jamais de l'abonnement. */
const OWNER_KEY = 'ologicos.push.user';
const API = '/api/push';

/** Raison pour laquelle cet appareil ne peut pas recevoir de notifications (`null` = tout est prêt). */
export type PushBlocker = 'insecure' | 'iosInstall' | 'unsupported' | 'denied' | 'noWorker' | 'androidApp';

const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => window.matchMedia?.('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;

const registration = async () => ('serviceWorker' in navigator ? navigator.serviceWorker.getRegistration() : undefined);
const currentSubscription = async () => (await registration())?.pushManager?.getSubscription() ?? null;

export async function pushBlocker(): Promise<PushBlocker | null> {
  // Application Android OlogicOS (WebView) : ses notifications passent par son propre canal, pas par le Web Push.
  if (navigator.userAgent.includes('OlogicOSAndroid')) return 'androidApp';
  if (!window.isSecureContext) return 'insecure';
  if (isIos() && !isStandalone()) return 'iosInstall'; // iOS n'expose le push qu'à l'application installée
  if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  // Sans service worker : certificat non reconnu par le navigateur (enregistrement refusé) ou serveur de développement.
  return (await registration()) ? null : 'noWorker';
}

const bytes = (base64url: string) => Uint8Array.from(atob(base64url.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function register(userId: string): Promise<void> {
  const reg = await registration();
  if (!reg) throw new Error('noWorker');
  const { publicKey } = await apiFetch<{ publicKey: string }>(`${API}/public-key`);
  const options = { userVisibleOnly: true, applicationServerKey: bytes(publicKey) };
  let sub: PushSubscription;
  try { sub = await reg.pushManager.subscribe(options); }
  catch {
    // Abonnement créé avec une autre clé (serveur réinstallé) : on repart de zéro.
    await (await reg.pushManager.getSubscription())?.unsubscribe();
    sub = await reg.pushManager.subscribe(options);
  }
  const { endpoint, keys } = sub.toJSON();
  await apiFetch(`${API}/subscriptions`, { method: 'POST', json: { endpoint, keys: { p256dh: keys?.p256dh, auth: keys?.auth } } });
  localStorage.setItem(OWNER_KEY, userId);
}

/** À appeler directement depuis un toucher (iOS refuse sinon la demande de permission). */
export async function enablePush(userId: string): Promise<boolean> {
  if ((await Notification.requestPermission()) !== 'granted') return false;
  await register(userId);
  return true;
}

async function unsubscribe(): Promise<void> {
  const sub = await currentSubscription();
  if (!sub) return;
  await apiFetch(`${API}/subscriptions`, { method: 'DELETE', json: { endpoint: sub.endpoint } }).catch(() => {});
  await sub.unsubscribe();
}

export async function disablePush(): Promise<void> {
  localStorage.removeItem(OWNER_KEY);
  await unsubscribe();
}

export const isPushEnabled = async (userId: string): Promise<boolean> =>
  localStorage.getItem(OWNER_KEY) === userId && !!(await currentSubscription());

export async function testPush(): Promise<void> {
  const sub = await currentSubscription();
  if (sub) await apiFetch(`${API}/test`, { method: 'POST', json: { endpoint: sub.endpoint } });
}

/** À chaque connexion : le serveur retrouve l'abonnement (session renouvelée) ; celui d'un autre compte est retiré. */
export async function syncPush(userId: string): Promise<void> {
  const owner = localStorage.getItem(OWNER_KEY);
  if (!owner || (await pushBlocker())) return;
  if (owner !== userId) await disablePush();
  else if (Notification.permission === 'granted') await register(userId);
}

// Déconnecté = plus aucune alerte sur cet appareil ; le choix est gardé pour la prochaine connexion du même compte
// (y compris après une déconnexion automatique pour inactivité).
onBeforeLogout(unsubscribe);
