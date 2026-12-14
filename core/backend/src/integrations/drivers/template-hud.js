import { HEX, EMOJI } from './severity.js';

// Courriel : les clients mail ignorent CSS externe et variables — styles inline obligatoires.
// Ces valeurs sont le SEUL endroit du cœur où des couleurs littérales sont tolérées (jamais dans le JSX/CSS des modules).
const BG = '#0b1220'; const CARD = '#111b2e'; const BORDER = '#1f3350'; const TEXT = '#d7e3f4'; const MUTED = '#8aa0bd'; const ACCENT = '#38bdf8';
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const L = {
  fr: { footer: 'Envoyé par OlogicOS — Ordi-Logic', attached: 'Pièce(s) jointe(s)' },
  en: { footer: 'Sent by OlogicOS — Ordi-Logic', attached: 'Attachment(s)' },
};

/** Gabarit HUD : `severity` colore le bandeau ; `bodyHtml` est de confiance (l'appelant échappe), `message` est échappé. */
export function renderHud({ title, message = '', bodyHtml = '', severity = 'info', fields = [], attachments = [], lang = 'fr', instanceName = 'OlogicOS' }) {
  const l = L[lang === 'en' ? 'en' : 'fr'];
  const color = HEX[severity] ?? ACCENT;
  const rows = fields.map((f) => `<tr><td style="padding:6px 10px;color:${MUTED};font-size:12px;border-top:1px solid ${BORDER}">${esc(f.name)}</td><td style="padding:6px 10px;color:${TEXT};font-size:13px;border-top:1px solid ${BORDER}">${esc(f.value)}</td></tr>`).join('');
  const att = attachments.length ? `<p style="margin:16px 0 0;color:${MUTED};font-size:12px">${l.attached} : ${attachments.map((a) => esc(a.filename)).join(', ')}</p>` : '';
  return `<!doctype html><html><body style="margin:0;padding:24px;background:${BG};font-family:Segoe UI,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;margin:0 auto;background:${CARD};border:1px solid ${BORDER};border-radius:8px;overflow:hidden">
<tr><td style="padding:10px 20px;background:${BG};border-bottom:3px solid ${color};color:${ACCENT};font-size:12px;letter-spacing:2px;text-transform:uppercase">${esc(instanceName)} ${EMOJI[severity] ?? ''}</td></tr>
<tr><td style="padding:20px"><h1 style="margin:0 0 12px;color:${TEXT};font-size:18px">${esc(title)}</h1>
${message ? `<p style="margin:0;color:${TEXT};font-size:14px;line-height:1.5;white-space:pre-wrap">${esc(message)}</p>` : ''}${bodyHtml}
${rows ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:16px">${rows}</table>` : ''}${att}</td></tr>
<tr><td style="padding:10px 20px;color:${MUTED};font-size:11px;border-top:1px solid ${BORDER}">${l.footer}</td></tr></table></body></html>`;
}
