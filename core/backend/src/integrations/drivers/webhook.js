import { IntegrationError } from '../errors.js';
import { assertSafeHost } from '../net-guard.js';
import { ok } from './severity.js';

const DEFAULT_TEMPLATE = { title: '{{title}}', message: '{{message}}', severity: '{{severity}}', timestamp: '{{timestamp}}', module: '{{module}}' };

/** Substitue {{var}} dans les VALEURS texte d'un objet JSON déjà parsé : aucune injection de structure JSON possible. */
export function renderTemplate(tpl, vars) {
  const sub = (v) => (typeof v === 'string' ? v.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => String(vars[k] ?? '')) : Array.isArray(v) ? v.map(sub) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, sub(x)])) : v);
  return sub(tpl);
}

export const create = (cfg, { rest }) => {
  const tpl = cfg.payloadTemplate ? JSON.parse(cfg.payloadTemplate) : DEFAULT_TEMPLATE;
  const extra = cfg.headers ? JSON.parse(cfg.headers) : {};
  return {
    async send(m) {
      const u = new URL(cfg.url);
      await assertSafeHost(u.hostname);
      const auth = cfg.authType === 'bearer' ? { type: 'bearer', token: cfg.authSecret }
        : cfg.authType === 'basic' ? (() => { const i = String(cfg.authSecret).indexOf(':'); if (i < 1) throw new IntegrationError('NOT_CONFIGURED'); return { type: 'basic', username: cfg.authSecret.slice(0, i), password: cfg.authSecret.slice(i + 1) }; })() : undefined;
      const json = renderTemplate(tpl, { title: m.title, message: m.message, severity: m.severity, timestamp: m.timestamp, module: m.module ?? '' });
      return ok(await rest.request({ url: cfg.url, method: cfg.method ?? 'POST', headers: extra, auth, json, timeoutMs: 10_000, maxBytes: 64 * 1024, responseType: 'text' }));
    },
  };
};
