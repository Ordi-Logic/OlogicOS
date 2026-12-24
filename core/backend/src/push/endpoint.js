// Le serveur poste vers l'URL fournie par le navigateur : seuls les services push connus sont acceptés (anti-SSRF).
const EXACT = new Set(['fcm.googleapis.com', 'android.googleapis.com', 'web.push.apple.com']);
const SUFFIXES = ['.push.services.mozilla.com', '.push.apple.com', '.notify.windows.com'];

export function isPushEndpoint(value) {
  let url;
  try { url = new URL(value); } catch { return false; }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return false;
  return EXACT.has(url.hostname) || SUFFIXES.some((s) => url.hostname.endsWith(s));
}
