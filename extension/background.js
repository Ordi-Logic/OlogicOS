// Option « proposer d'enregistrer » : garde en mémoire (jamais sur disque) l'identifiant relevé et pose une pastille.
import { ext, pageOrigin, lock } from './lib.js';

const TTL_MS = 2 * 60_000;

ext.runtime.onMessage.addListener((msg, sender) => {
  // L'origine vient du navigateur (`sender`), jamais du message.
  const origin = sender.id === ext.runtime.id && sender.frameId === 0 ? pageOrigin(sender.url) : null;
  if (msg?.type !== 'captured' || !origin || !sender.tab) return;
  void (async () => {
    const username = String(msg.username ?? '').slice(0, 256);
    const password = String(msg.password ?? '').slice(0, 4096);
    const { lastFill } = await ext.storage.session.get('lastFill');
    // Ce que l'extension vient de remplir est déjà connu.
    if (!password || (lastFill?.origin === origin && lastFill.password === password)) return;
    await ext.storage.session.set({ pending: { origin, username, password, until: Date.now() + TTL_MS } });
    await ext.action.setBadgeText({ text: '+' });
  })();
});

/** Enregistre ou retire le relevé selon l'option et l'autorisation réellement accordée. */
async function sync() {
  const { capture } = await ext.storage.local.get('capture');
  const allowed = capture === true && await ext.permissions.contains({ origins: ['https://*/*', 'http://*/*'] });
  const registered = (await ext.scripting.getRegisteredContentScripts({ ids: ['capture'] })).length > 0;
  if (allowed && !registered) await ext.scripting.registerContentScripts([{ id: 'capture', js: ['capture.js'], matches: ['https://*/*', 'http://*/*'], runAt: 'document_idle' }]);
  if (!allowed && registered) await ext.scripting.unregisterContentScripts({ ids: ['capture'] });
}

ext.runtime.onInstalled.addListener(() => void sync());
ext.runtime.onStartup.addListener(() => { void sync(); void lock(); });
// Session de l'ordinateur verrouillée : le coffre l'est aussi. (L'inactivité est décomptée par le serveur.)
ext.idle.onStateChanged.addListener((state) => { if (state === 'locked') void lock(); });
ext.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes.capture) void sync(); });
ext.permissions.onRemoved.addListener(() => void sync());
