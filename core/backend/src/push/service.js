import webpush from 'web-push';
import { createRecipientFilter, isAlertable } from '../system/alert-recipients.js';

export const PRIVATE_KEY_AAD = 'system:webpush:privateKey';
const COOLDOWN_MS = 5 * 60_000;
const RETRY_MS = 30_000; // aucun appareil atteint
const MAX_DEVICES = 10;
const DEFAULT_SUBJECT = 'https://github.com/Ordi-Logic/OlogicOS';
const TEXT = {
  fr: { warning: 'Avertissement', error: 'Erreur', critical: 'Alerte critique', test: 'Test', testBody: 'Les notifications fonctionnent sur cet appareil.', approve: 'Approuver', reject: 'Refuser', approved: 'Action approuvée', rejected: 'Action refusée', gone: 'Demande expirée ou déjà traitée', failed: 'Échec : ouvrez OlogicOS' },
  en: { warning: 'Warning', error: 'Error', critical: 'Critical alert', test: 'Test', testBody: 'Notifications work on this device.', approve: 'Approve', reject: 'Reject', approved: 'Action approved', rejected: 'Action rejected', gone: 'Request expired or already handled', failed: 'Failed: open OlogicOS' },
};
const textOf = (u) => TEXT[u.locale === 'en' ? 'en' : 'fr'];

/**
 * Notifications Web Push : mêmes destinataires que les courriels personnels, sur chaque appareil abonné.
 * Contenu = gravité, type et module uniquement (affiché sur un écran verrouillé : zéro payload, zéro secret).
 * Un abonnement ne vaut que tant que la session qui l'a créé n'est pas révoquée (`tokenVersion`) : déconnexion globale,
 * mot de passe ou droits modifiés, compte désactivé ou supprimé le suppriment au prochain envoi.
 */
export function createPushService({ repo, users, instances, crypto, settings, bus, log, groupResolver, subject = process.env.OLOGICOS_VAPID_SUBJECT || DEFAULT_SUBJECT, send = (s, p, o) => webpush.sendNotification(s, p, o), now = Date.now }) {
  const recipients = createRecipientFilter({ instances, groupResolver });
  const last = new Map();
  let keys = null;

  async function vapid() {
    if (keys) return keys;
    let doc = await repo.getKeys();
    if (!doc) {
      const pair = webpush.generateVAPIDKeys();
      await repo.insertKeys({ publicKey: pair.publicKey, privateKey: crypto.encrypt(pair.privateKey, PRIVATE_KEY_AAD) });
      doc = await repo.getKeys();
    }
    keys = { publicKey: doc.publicKey, privateKey: crypto.decrypt(doc.privateKey, PRIVATE_KEY_AAD) };
    return keys;
  }

  const isLive = (user, sub) => !!user && user.isActive !== false && user.serviceOnly !== true && (user.tokenVersion ?? 0) === sub.tv;
  const title = (label) => `${settings?.get().general?.instanceName ?? 'OlogicOS'} — ${label}`;

  /** Envoie à un appareil ; `false` si le service push l'a refusé (l'abonnement expiré est supprimé). */
  async function deliver(sub, message, ttl = 3600) {
    try {
      await send({ endpoint: sub.endpoint, keys: sub.keys }, JSON.stringify(message), { vapidDetails: { subject, ...(await vapid()) }, TTL: ttl, timeout: 10_000 });
      return true;
    } catch (e) {
      if (e?.statusCode === 404 || e?.statusCode === 410) await repo.remove(sub.endpoint);
      else log?.warn?.({ status: e?.statusCode, code: e?.code }, 'Notification push non envoyée');
      return false;
    }
  }

  async function onEvent(ev) {
    if (!isAlertable(ev)) return;
    const all = await repo.list();
    if (!all.length) return;
    const byUser = new Map();
    for (const s of all) byUser.set(s.userId, [...(byUser.get(s.userId) ?? []), s]);
    const owners = [];
    for (const [userId, subs] of byUser) {
      const user = await users.findById(userId);
      const live = subs.filter((s) => isLive(user, s));
      for (const s of subs) if (!live.includes(s)) await repo.remove(s.endpoint);
      if (live.length) owners.push(user);
    }
    for (const u of await recipients(ev, owners)) {
      const key = `${u._id}:${ev.type}:${ev.instanceId ?? ''}`;
      if (now() - (last.get(key) ?? 0) < COOLDOWN_MS) continue;
      last.set(key, now());
      if (last.size > 2000) last.clear();
      const message = { title: title(textOf(u)[ev.severity]), body: `${ev.type}${ev.moduleId ? ` (${ev.moduleId})` : ''}`, severity: ev.severity, tag: key };
      const results = await Promise.all(byUser.get(String(u._id)).filter((s) => isLive(u, s)).map((s) => deliver(s, message)));
      if (!results.some(Boolean)) last.set(key, now() - COOLDOWN_MS + RETRY_MS);
    }
  }

  /** Action à traiter par un compte (`system/user-notify.js`), avec ses boutons. */
  async function notifyAction(user, { moduleId, ref, token, expiresAt, title: heading, body, actions }) {
    const t = textOf(user);
    const locale = user.locale === 'en' ? 'en' : 'fr';
    const ttl = Math.max(1, Math.round((expiresAt.getTime() - now()) / 1000));
    const message = {
      title: title(heading[locale]), body: body[locale], tag: `action:${ref}`, severity: 'warning',
      url: `/?open=${moduleId}&ref=${ref}`,
      actions: actions.map((a) => ({ action: a, title: t[a] })),
      decide: { url: `/api/modules/${moduleId}/actions/${ref}`, token, results: { approve: t.approved, reject: t.rejected, gone: t.gone, failed: t.failed } },
    };
    for (const s of await repo.listByUser(String(user._id))) {
      if (isLive(user, s)) await deliver(s, message, ttl);
      else await repo.remove(s.endpoint);
    }
  }

  const stop = bus?.onAny((ev) => onEvent(ev).catch((e) => log?.warn?.({ code: e?.code ?? 'FAILED' }, 'Notifications push : échec'))) ?? (() => {});

  return {
    stop,
    onEvent,
    notifyAction,
    publicKey: async () => (await vapid()).publicKey,
    async subscribe(user, { endpoint, keys: subKeys }) {
      const userId = String(user._id);
      await repo.upsert({ endpoint, userId, keys: { p256dh: subKeys.p256dh, auth: subKeys.auth }, tv: user.tokenVersion ?? 0 });
      const mine = await repo.listByUser(userId);
      for (const old of mine.filter((s) => s.endpoint !== endpoint).slice(0, Math.max(0, mine.length - MAX_DEVICES))) await repo.remove(old.endpoint);
    },
    /** Désabonnement / test : uniquement ses propres appareils. */
    async own(user, endpoint) {
      const sub = await repo.findByEndpoint(endpoint);
      return sub && sub.userId === String(user._id) ? sub : null;
    },
    remove: (endpoint) => repo.remove(endpoint),
    test: (user, sub) => deliver(sub, { title: title(textOf(user).test), body: textOf(user).testBody, severity: 'info', tag: 'test' }),
  };
}
