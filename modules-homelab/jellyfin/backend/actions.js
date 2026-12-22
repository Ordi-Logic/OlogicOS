import * as V from './validate.js';
import { itemsOf, tasksOf } from './parse.js';

const sid = (v) => encodeURIComponent(V.sessionId(v));

/** Affiche un message sur l'écran du client. `Header`/`Text` ne sont ni journalisés ni émis. */
export function sendMessage(api, sessionId, { header, text, timeoutMs } = {}) {
  const body = { Header: V.text(header, 60) || 'OlogicOS', Text: V.text(text, 200), TimeoutMs: V.int(timeoutMs, 5000, 1000, 60_000) };
  if (!body.Text) throw Object.assign(new Error('invalid_input'), { code: 'invalid_input' });
  return api.act('POST', `Sessions/${sid(sessionId)}/Message`, { json: body });
}

export const pause = (api, sessionId) => api.act('POST', `Sessions/${sid(sessionId)}/Playing/Pause`);
export const unpause = (api, sessionId) => api.act('POST', `Sessions/${sid(sessionId)}/Playing/Unpause`);

/** Arrête la lecture ; un message optionnel est affiché d'abord (échec du message ignoré : l'arrêt prime). */
export async function stop(api, sessionId, message) {
  const text = V.text(message, 200);
  const id = sid(sessionId);
  if (text) { try { await sendMessage(api, sessionId, { text }); } catch { /* le message n'est pas critique */ } }
  return api.act('POST', `Sessions/${id}/Playing/Stop`);
}

export const scanLibraries = (api) => api.act('POST', 'Library/Refresh');
export const runTask = (api, taskId) => api.act('POST', `ScheduledTasks/Running/${V.guid(taskId)}`);
export const tasks = async (api) => tasksOf(await api.json('ScheduledTasks'));

export async function search(api, query, limit = 10) {
  const body = await api.json('Items', { searchTerm: V.query(query), Recursive: true, IncludeItemTypes: 'Movie,Series,Episode,MusicAlbum', Fields: 'DateCreated', Limit: V.int(limit, 10, 1, 25) });
  return itemsOf(body, 25);
}

/** Jaquette → data-URI (la clé API ne quitte jamais le backend ; la CSP n'autorise que `data:`). */
export async function art(api, itemId, w, h) {
  const id = V.guid(itemId);
  const { contentType, data } = await api.image(`Items/${id}/Images/Primary`, { maxWidth: V.int(w, 240, 32, 1024), maxHeight: V.int(h, 360, 32, 1536), quality: 80 });
  return { dataUrl: `data:${contentType};base64,${data.toString('base64')}` };
}
