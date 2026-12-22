import { randomBytes } from 'node:crypto';
import { normalizeMail, fromHeader } from './mail-common.js';
import { IntegrationError } from '../errors.js';
import { ok } from './severity.js';

const HOSTS = { us: 'api.mailgun.net', eu: 'api.eu.mailgun.net' };
const DOMAIN = /^[A-Za-z0-9.-]{3,253}$/;
const clean = (v) => String(v).replace(/[\r\n"]/g, ' ');

/** Corps multipart/form-data construit à la main (rest.request n'a pas d'option formulaire). */
function multipart(fields, files) {
  const boundary = `----ologicos${randomBytes(12).toString('hex')}`;
  const parts = [];
  for (const [name, value] of fields) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n`), Buffer.from(String(value), 'utf8'), Buffer.from('\r\n'));
  }
  for (const a of files) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="attachment"; filename="${clean(a.filename)}"\r\nContent-Type: ${clean(a.contentType)}\r\n\r\n`), a.content, Buffer.from('\r\n'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

export const create = (cfg, { rest }) => ({
  async send(mail) {
    if (!DOMAIN.test(String(cfg.domain ?? ''))) throw new IntegrationError('NOT_CONFIGURED');
    const m = await normalizeMail(mail, cfg);
    const f = fromHeader(cfg);
    if (!m.html && !m.text) throw new IntegrationError('INVALID_INPUT');
    const fields = [['from', `${f.name} <${f.address}>`], ...m.to.map((a) => ['to', a]), ...m.cc.map((a) => ['cc', a]), ['subject', m.subject]];
    if (m.html) fields.push(['html', m.html]);
    if (m.text) fields.push(['text', m.text]);
    const { body, contentType } = multipart(fields, m.attachments);
    return ok(await rest.request({
      url: `https://${HOSTS[cfg.apiRegion] ?? HOSTS.us}/v3/${cfg.domain}/messages`, method: 'POST',
      auth: { type: 'basic', username: 'api', password: cfg.apiKey },
      headers: { 'content-type': contentType }, body,
      timeoutMs: 20_000, maxBytes: 64 * 1024,
    }));
  },
});
