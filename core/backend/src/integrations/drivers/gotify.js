import { PRIORITY, clip, ok } from './severity.js';

export const create = (cfg, { rest }) => ({
  async send(m) {
    const extra = m.fields.map((f) => `${f.name}: ${f.value}`).join('\n');
    return ok(await rest.request({
      baseUrl: cfg.url, path: 'message', method: 'POST', headers: { 'x-gotify-key': cfg.token },
      json: { title: clip(m.title, 200), message: clip(extra ? `${m.message}\n\n${extra}` : m.message, 4000) || '-', priority: PRIORITY[m.severity] },
      timeoutMs: 10_000, maxBytes: 64 * 1024, responseType: 'text',
    }));
  },
});
