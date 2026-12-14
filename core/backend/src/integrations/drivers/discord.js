import { COLOR, clip, ok } from './severity.js';

export const create = (cfg, { rest }) => ({
  async send(m) {
    const embed = {
      title: clip(m.title, 256), description: clip(m.message, 4000), color: COLOR[m.severity], timestamp: m.timestamp,
      footer: { text: `OlogicOS${m.module ? ` · ${m.module}` : ''} · ${m.severity}` },
      ...(m.fields.length ? { fields: m.fields.map((f) => ({ name: f.name, value: f.value, inline: f.inline })) } : {}),
    };
    return ok(await rest.request({ url: cfg.webhookUrl, method: 'POST', json: { username: 'OlogicOS', embeds: [embed] }, timeoutMs: 10_000, maxBytes: 64 * 1024, responseType: 'text' }));
  },
});
