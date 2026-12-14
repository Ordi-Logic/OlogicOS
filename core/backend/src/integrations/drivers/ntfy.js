import { NTFY_PRIORITY, clip, ok } from './severity.js';

const TAGS = { info: 'information_source', warning: 'warning', critical: 'rotating_light' };
export const create = (cfg, { rest }) => ({
  async send(m) {
    const extra = m.fields.map((f) => `${f.name}: ${f.value}`).join('\n');
    return ok(await rest.request({
      baseUrl: cfg.url, path: cfg.topic, method: 'POST', body: clip(extra ? `${m.message}\n\n${extra}` : m.message, 4000) || '-',
      headers: {
        // En-têtes HTTP : ASCII seulement (les accents sont encodés RFC 2047 par ntfy via « Title »).
        title: clip(m.title, 200).replace(/[^\x20-\x7E]/g, '?'), priority: String(NTFY_PRIORITY[m.severity]), tags: TAGS[m.severity], 'content-type': 'text/plain; charset=utf-8',
        ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}),
      },
      timeoutMs: 10_000, maxBytes: 64 * 1024, responseType: 'text',
    }));
  },
});
