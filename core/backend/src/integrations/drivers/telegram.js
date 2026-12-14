import { EMOJI, clip, ok } from './severity.js';

const mdEsc = (s) => String(s).replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, '\\$&');
const htmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const create = (cfg, { rest }) => ({
  async send(m) {
    const html = cfg.parseMode !== 'MarkdownV2';
    const e = html ? htmlEsc : mdEsc;
    const b = (s) => (html ? `<b>${e(s)}</b>` : `*${e(s)}*`);
    const lines = [`${EMOJI[m.severity]} ${b(m.title)}`, e(m.message), ...m.fields.map((f) => `${b(f.name)}: ${e(f.value)}`)].filter(Boolean);
    return ok(await rest.request({
      url: `https://api.telegram.org/bot${cfg.botToken}/sendMessage`, method: 'POST',
      json: { chat_id: cfg.chatId, text: clip(lines.join('\n'), 4096), parse_mode: html ? 'HTML' : 'MarkdownV2', disable_web_page_preview: true },
      timeoutMs: 10_000, maxBytes: 64 * 1024,
    }));
  },
});
