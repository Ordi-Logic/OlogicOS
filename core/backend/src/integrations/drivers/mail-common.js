import { IntegrationError } from '../errors.js';

export const MAX_ATTACH_BYTES = 25 * 1024 * 1024;
const list = (v) => (Array.isArray(v) ? v : String(v ?? '').split(/[,;\s]+/)).map((s) => String(s).trim()).filter(Boolean);
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/** Valide/normalise une demande d'envoi : destinataires (défaut du driver), taille des PJ. Anti-injection d'en-têtes (CR/LF). */
export async function normalizeMail(mail, cfg) {
  const to = list(mail.to).length ? list(mail.to) : list(cfg.defaultRecipients);
  const cc = list(mail.cc);
  if (!to.length) throw new IntegrationError('NOT_CONFIGURED');
  if (to.length + cc.length > 50 || [...to, ...cc].some((a) => !EMAIL.test(a) || /[\r\n]/.test(a))) throw new IntegrationError('INVALID_INPUT');
  const subject = String(mail.subject ?? '').replace(/[\r\n]+/g, ' ').slice(0, 300);
  if (!subject) throw new IntegrationError('INVALID_INPUT');
  let total = 0;
  const attachments = [];
  for (const a of mail.attachments ?? []) {
    const content = Buffer.isBuffer(a.content) ? a.content : typeof a.content === 'string' ? Buffer.from(a.content) : null;
    if (!content) throw new IntegrationError('INVALID_INPUT'); // flux non supporté pour le courriel : le tamponner côté appelant
    total += content.length;
    if (total > MAX_ATTACH_BYTES) throw new IntegrationError('TOO_LARGE');
    attachments.push({ filename: String(a.filename ?? 'file').replace(/[\r\n"\\/]/g, '_').slice(0, 200), contentType: a.contentType || 'application/octet-stream', content });
  }
  return { to, cc, subject, html: mail.html ?? undefined, text: mail.text ?? undefined, attachments };
}
export const fromHeader = (cfg) => ({ name: String(cfg.fromName ?? 'OlogicOS').replace(/[\r\n"<>]/g, ''), address: cfg.fromAddress });
