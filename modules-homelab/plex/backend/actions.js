import * as V from './validate.js';
import { searchOf, butlerOf } from './parse.js';

/** Interrompt une session ; `reason` est affiché au client mais jamais journalisé ni émis. */
export async function terminateSession(api, sessionId, reason) {
  const query = { sessionId: V.sessionId(sessionId) };
  const r = V.reason(reason);
  if (r) query.reason = r;
  return api.act('GET', 'status/sessions/terminate', query);
}

export const scanLibrary = (api, section) => {
  const s = V.sectionId(section);
  return api.act('GET', `library/sections/${s}/refresh`);
};

export const emptyTrash = (api, section) => {
  const s = V.sectionId(section);
  if (s === 'all') throw Object.assign(new Error('invalid_input'), { code: 'invalid_input' });
  return api.act('PUT', `library/sections/${s}/emptyTrash`);
};

export const optimize = (api) => api.act('PUT', 'library/optimize', { async: 1 });

export const search = async (api, query, limit = 10) => searchOf(await api.container('hubs/search', { query: V.query(query), limit: 25 }), limit);

export const butler = async (api) => butlerOf(await api.container('butler'));

/** Jaquette → data-URI (le jeton Plex ne quitte jamais le backend ; la CSP n'autorise que `data:`). */
export async function art(api, path, w, h) {
  const p = V.artPath(path);
  const width = V.int(w, 240, 32, 1024); const height = V.int(h, 360, 32, 1536);
  const { contentType, data } = await api.image('photo/:/transcode', { width, height, minSize: 1, upscale: 1, url: p });
  return { dataUrl: `data:${contentType};base64,${data.toString('base64')}` };
}
