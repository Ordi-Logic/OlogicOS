import { normalizeMail, fromHeader } from './mail-common.js';
import { assertSafeHost } from '../net-guard.js';
import { toIntegrationError } from '../errors.js';

export async function create(cfg, deps) {
  await assertSafeHost(cfg.host);
  const make = deps.factories?.smtp ?? (async (opts) => (await import('nodemailer')).default.createTransport(opts));
  const security = cfg.security ?? 'starttls';
  const transport = await make({
    host: cfg.host, port: cfg.port, secure: security === 'tls', requireTLS: security === 'starttls', ignoreTLS: security === 'none',
    ...(cfg.username ? { auth: { user: cfg.username, pass: cfg.password ?? '' } } : {}),
    tls: { rejectUnauthorized: cfg.ignoreTlsErrors !== true },
    pool: true, maxConnections: 3, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 30_000,
  });
  return {
    async send(mail) {
      const m = await normalizeMail(mail, cfg);
      try {
        await transport.sendMail({ from: fromHeader(cfg), to: m.to, cc: m.cc.length ? m.cc : undefined, subject: m.subject, html: m.html, text: m.text, attachments: m.attachments });
        return { ok: true };
      } catch (e) { throw toIntegrationError(e); }
    },
    close: () => transport.close?.(),
  };
}
