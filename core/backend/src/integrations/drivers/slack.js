import { EMOJI, clip, ok } from './severity.js';

export const create = (cfg, { rest }) => ({
  async send(m) {
    const blocks = [
      { type: 'header', text: { type: 'plain_text', text: clip(`${EMOJI[m.severity]} ${m.title}`, 150) } },
      ...(m.message ? [{ type: 'section', text: { type: 'mrkdwn', text: clip(m.message, 3000) } }] : []),
      ...(m.fields.length ? [{ type: 'section', fields: m.fields.slice(0, 10).map((f) => ({ type: 'mrkdwn', text: clip(`*${f.name}*\n${f.value}`, 2000) })) }] : []),
      { type: 'context', elements: [{ type: 'mrkdwn', text: `OlogicOS${m.module ? ` · ${m.module}` : ''} · ${m.severity}` }] },
    ];
    return ok(await rest.request({ url: cfg.webhookUrl, method: 'POST', json: { text: clip(`${m.title}: ${m.message}`, 3000), blocks }, timeoutMs: 10_000, maxBytes: 64 * 1024, responseType: 'text' }));
  },
});
