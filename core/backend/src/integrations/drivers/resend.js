import { normalizeMail, fromHeader } from './mail-common.js';
import { IntegrationError } from '../errors.js';
import { ok } from './severity.js';

export const create = (cfg, { rest }) => ({
  async send(mail) {
    const m = await normalizeMail(mail, cfg);
    const f = fromHeader(cfg);
    if (!m.html && !m.text) throw new IntegrationError('INVALID_INPUT');
    return ok(await rest.request({
      url: 'https://api.resend.com/emails', method: 'POST', auth: { type: 'bearer', token: cfg.apiKey },
      json: {
        from: `${f.name} <${f.address}>`, to: m.to, ...(m.cc.length ? { cc: m.cc } : {}), subject: m.subject, ...(m.html ? { html: m.html } : {}), ...(m.text ? { text: m.text } : {}),
        ...(m.attachments.length ? { attachments: m.attachments.map((a) => ({ filename: a.filename, content: a.content.toString('base64') })) } : {}),
      },
      timeoutMs: 20_000, maxBytes: 64 * 1024,
    }));
  },
});
