const CHANNEL_DRIVER = { discord: 'discord', slack: 'slack', gotify: 'gotify', ntfy: 'ntfy', voipms: 'voip-ms-bridge' };

/**
 * Migration idempotente : l'ancien canal global (`settings.notifications`) devient une instance de notification par défaut,
 * uniquement si AUCUNE instance de notification n'existe encore. Retourne l'instance créée ou null.
 */
export async function migrateLegacyNotifications({ service, settings, log }) {
  try {
    if ((await service.options({ category: 'notification' })).length) return null;
    const n = settings?.get().notifications;
    const driver = CHANNEL_DRIVER[n?.channel];
    if (!n || !driver) return null;
    let config;
    if (driver === 'voip-ms-bridge') { if (!n.voipmsInstanceId || !n.smsTo) return null; config = { voipmsInstanceId: n.voipmsInstanceId, smsTo: n.smsTo }; }
    else {
      const url = settings.getNotificationUrl?.();
      if (!url) return null;
      if (driver === 'discord' || driver === 'slack') config = { webhookUrl: url };
      else if (driver === 'gotify') { // l'ancienne URL Gotify embarque le jeton : …/message?token=XXX
        const u = new URL(url); const token = u.searchParams.get('token'); if (!token) return null;
        config = { url: `${u.origin}${u.pathname.replace(/\/message\/?$/, '')}`, token };
      } else { const u = new URL(url); const topic = u.pathname.replace(/^\/+|\/+$/g, ''); if (!topic) return null; config = { url: u.origin, topic }; }
    }
    const created = await service.create({ name: 'Notifications globales (migré)', driver, config, isDefault: true });
    log?.info?.({ driver }, 'Canal de notification global migré vers le hub d\'intégrations');
    return created;
  } catch (e) { log?.warn?.({ err: e.message }, 'Migration des notifications non effectuée'); return null; }
}
