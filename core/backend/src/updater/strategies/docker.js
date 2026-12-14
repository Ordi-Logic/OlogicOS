import { request } from 'undici';
import { UpdaterError } from '../github.js';

/**
 * Mode Docker/Compose : une image est immuable, la mise à jour passe par un mécanisme externe (Watchtower, Portainer…)
 * déclenché par un webhook HTTP(S) configuré par l'hôte (UPDATER_DOCKER_WEBHOOK_URL). Sans lui : MANUAL_REQUIRED.
 * Aucune rétroaction automatique n'est possible ici : le HEALTHCHECK de l'image et l'orchestrateur gardent la main.
 */
export function dockerAvailable({ webhookUrl }) {
  if (!webhookUrl) return { ok: false, code: 'MANUAL_REQUIRED' };
  let u; try { u = new URL(webhookUrl); } catch { return { ok: false, code: 'WEBHOOK_INVALID' }; }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return { ok: false, code: 'WEBHOOK_INVALID' };
  return { ok: true };
}

export async function triggerWebhook({ webhookUrl, token, payload }) {
  const a = dockerAvailable({ webhookUrl });
  if (!a.ok) throw new UpdaterError(a.code);
  try {
    const res = await request(webhookUrl, {
      method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'OlogicOS-Updater', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(payload), headersTimeout: 15_000, bodyTimeout: 15_000,
    });
    await res.body.dump?.().catch(() => {});
    if (res.statusCode >= 300) throw new UpdaterError('WEBHOOK_FAILED');
  } catch (e) { throw e instanceof UpdaterError ? e : new UpdaterError('WEBHOOK_FAILED'); }
}
