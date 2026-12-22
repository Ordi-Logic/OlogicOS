import { parseCron } from './cron.js';
import { OPERATORS } from './conditions.js';
import { validateTemplates } from './template.js';

export const CATEGORIES = ['energy', 'thermal', 'security', 'maintenance', 'network', 'custom'];
export const SEVERITIES = ['info', 'warning', 'critical'];
const INSTANCE_ID = /^([a-z0-9][a-z0-9-]{1,59})?$/;
const FILE_TYPES = ['text/plain', 'application/json', 'text/csv', 'text/markdown', 'text/html'];
const ID = /^[a-z][a-z0-9_]{0,31}$/;
const EVENT = /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*\.(?:[a-z0-9_-]+|\*)$/;
const HEADER = /^[A-Za-z0-9-]{1,64}$/;
const FORBIDDEN_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection']);
export const MAX_ACTIONS = 20;
const MAX_ARGS_CHARS = 16_384;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v, max) => typeof v === 'string' && v.length <= max;

/** IPv4 / hôtes interdits comme cible sortante (boucle locale, métadonnées cloud, 0/8, multicast). */
export function isBlockedHost(host) {
  const h = String(host).toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h === '::1' || h === '::' || h.startsWith('fe80:')) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 0 || (a === 169 && b === 254) || a >= 224;
}

/**
 * Valide et normalise une règle (entrée API). `catalog` = { events:Set<string>, tools:Map<name,def> }.
 * Retourne { rule, errors: ['chemin: code'] }. Les références inconnues (événement, outil) ne sont des
 * erreurs que pour une règle ACTIVÉE (une règle désactivée peut survivre au retrait d'un module).
 */
export function validateRule(input, catalog = null) {
  const errors = [];
  const err = (path, code) => errors.push(`${path}: ${code}`);
  const r = isObj(input) ? input : {};
  const rule = {};

  if (!str(r.name, 100) || !r.name.trim()) err('name', 'required'); else rule.name = r.name.trim();
  rule.description = str(r.description ?? '', 500) ? (r.description ?? '') : (err('description', 'too_long'), '');
  rule.enabled = r.enabled === true;
  rule.category = CATEGORIES.includes(r.category) ? r.category : (r.category === undefined ? 'custom' : (err('category', 'invalid'), 'custom'));
  rule.tags = Array.isArray(r.tags ?? []) && (r.tags ?? []).length <= 10 && (r.tags ?? []).every((t) => str(t, 40)) ? (r.tags ?? []) : (err('tags', 'invalid'), []);
  rule.pinned = r.pinned === true;
  const intIn = (key, def, lo, hi) => {
    const v = r[key] === undefined ? def : r[key];
    if (!Number.isInteger(v) || v < lo || v > hi) { err(key, 'out_of_range'); return def; }
    return v;
  };
  rule.cooldownSec = intIn('cooldownSec', 60, 0, 86_400);
  rule.maxExecutionsPerHour = intIn('maxExecutionsPerHour', 10, 1, 1000);
  rule.executionDepthLimit = intIn('executionDepthLimit', 3, 0, 10);

  // ── Déclencheur ──
  const t = isObj(r.trigger) ? r.trigger : {};
  switch (t.type) {
    case 'module_event':
      if (!str(t.eventType, 100) || !EVENT.test(t.eventType)) err('trigger.eventType', 'invalid');
      else if (rule.enabled && catalog && !matchesCatalog(t.eventType, catalog.events)) err('trigger.eventType', 'unknown_event');
      for (const k of ['sourceModuleId', 'sourceInstanceId']) if (t[k] !== undefined && t[k] !== '' && !str(t[k], 64)) err(`trigger.${k}`, 'invalid');
      rule.trigger = { type: 'module_event', eventType: t.eventType, ...(t.sourceModuleId ? { sourceModuleId: t.sourceModuleId } : {}), ...(t.sourceInstanceId ? { sourceInstanceId: t.sourceInstanceId } : {}) };
      break;
    case 'schedule': {
      const hasCron = typeof t.cron === 'string' && t.cron.trim();
      const hasEvery = t.everySec !== undefined && t.everySec !== null && t.everySec !== '';
      if (Boolean(hasCron) === Boolean(hasEvery)) err('trigger', 'cron_xor_every');
      else if (hasCron) { try { parseCron(t.cron); } catch { err('trigger.cron', 'invalid'); } }
      else if (!Number.isInteger(t.everySec) || t.everySec < 10 || t.everySec > 7 * 86_400) err('trigger.everySec', 'out_of_range');
      rule.trigger = { type: 'schedule', ...(hasCron ? { cron: t.cron.trim() } : { everySec: t.everySec }) };
      break;
    }
    case 'webhook': rule.trigger = { type: 'webhook' }; break;
    case 'manual': rule.trigger = { type: 'manual' }; break;
    default: err('trigger.type', 'invalid'); rule.trigger = { type: 'manual' };
  }

  // ── Conditions ──
  const countItems = { n: 0 };
  const cond = (c, path, depth) => {
    if (!isObj(c)) { err(path, 'invalid'); return null; }
    if (Array.isArray(c.items)) {
      if (depth > 1) { err(path, 'too_deep'); return null; }
      if (!['AND', 'OR'].includes(c.operator)) err(`${path}.operator`, 'invalid');
      return { operator: c.operator === 'OR' ? 'OR' : 'AND', items: c.items.map((x, i) => cond(x, `${path}.items[${i}]`, depth + 1)).filter(Boolean) };
    }
    if (++countItems.n > 20) { err(path, 'too_many'); return null; }
    if (c.kind === 'time') {
      const ok = (v) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
      if (!ok(c.from) || !ok(c.to)) err(path, 'invalid_time');
      return { kind: 'time', from: c.from, to: c.to };
    }
    if (c.kind === 'payload' || c.kind === 'mcp') {
      if (!OPERATORS.includes(c.op)) err(`${path}.op`, 'invalid_operator');
      if (c.kind === 'payload' && (!str(c.path, 200) || !c.path.trim())) err(`${path}.path`, 'required');
      if (c.value !== undefined && JSON.stringify(c.value ?? null).length > 2000) err(`${path}.value`, 'too_long');
      try { validateTemplates(c.value); } catch { err(`${path}.value`, 'bad_template'); }
      if (c.kind === 'payload') return { kind: 'payload', path: String(c.path ?? '').trim(), op: c.op, value: c.value };
      const def = catalog?.tools.get(c.toolName);
      if (!str(c.toolName, 100) || !c.toolName) err(`${path}.toolName`, 'required');
      else if (catalog && !def) { if (rule.enabled) err(`${path}.toolName`, 'unknown_tool'); }
      else if (def && !def.readOnly) err(`${path}.toolName`, 'not_read_only');
      if (rule.enabled && def?.moduleId !== null && !str(c.instanceId, 64)) err(`${path}.instanceId`, 'required');
      if (!isObj(c.arguments ?? {})) err(`${path}.arguments`, 'invalid');
      return { kind: 'mcp', toolName: c.toolName, instanceId: c.instanceId ?? '', arguments: c.arguments ?? {}, path: c.path ?? '', op: c.op, value: c.value };
    }
    err(path, 'invalid_kind');
    return null;
  };
  rule.conditions = r.conditions === undefined || r.conditions === null ? { operator: 'AND', items: [] } : cond({ operator: 'AND', ...r.conditions }, 'conditions', 0) ?? { operator: 'AND', items: [] };

  // ── Actions ──
  const seen = new Set();
  const step = (a, path, nested) => {
    if (!isObj(a)) { err(path, 'invalid'); return null; }
    if (!str(a.stepId, 32) || !ID.test(a.stepId)) err(`${path}.stepId`, 'invalid_id');
    else if (seen.has(a.stepId)) err(`${path}.stepId`, 'duplicate');
    else seen.add(a.stepId);
    const base = { stepId: a.stepId, name: str(a.name ?? '', 100) ? (a.name ?? '') : (err(`${path}.name`, 'too_long'), ''), onError: a.onError === 'continue' ? 'continue' : 'stop' };
    if (a.onError !== undefined && !['stop', 'continue'].includes(a.onError)) err(`${path}.onError`, 'invalid');
    const tpl = (v, p) => { try { validateTemplates(v); } catch { err(p, 'bad_template'); } };
    switch (a.type) {
      case 'mcp_tool': {
        if (!str(a.toolName, 100) || !a.toolName) err(`${path}.toolName`, 'required');
        else if (a.toolName.startsWith('automation_engine_')) err(`${path}.toolName`, 'forbidden_tool');
        else if (rule.enabled && catalog && !catalog.tools.has(a.toolName)) err(`${path}.toolName`, 'unknown_tool');
        if (rule.enabled && catalog?.tools.get(a.toolName)?.moduleId !== null && !str(a.instanceId, 64)) err(`${path}.instanceId`, 'required');
        const args = a.arguments ?? {};
        if (!isObj(args) || JSON.stringify(args).length > MAX_ARGS_CHARS) err(`${path}.arguments`, 'invalid');
        else tpl(args, `${path}.arguments`);
        return { ...base, type: 'mcp_tool', toolName: a.toolName, instanceId: a.instanceId ?? '', arguments: isObj(args) ? args : {} };
      }
      case 'delay':
        if (!Number.isInteger(a.seconds) || a.seconds < 1 || a.seconds > 300) err(`${path}.seconds`, 'out_of_range');
        return { ...base, type: 'delay', seconds: a.seconds };
      case 'notification':
        if (!SEVERITIES.includes(a.severity)) err(`${path}.severity`, 'invalid');
        if (!str(a.title, 200) || !a.title) err(`${path}.title`, 'required');
        if (!str(a.message ?? '', 1000)) err(`${path}.message`, 'too_long');
        tpl(a.title, `${path}.title`); tpl(a.message, `${path}.message`);
        return { ...base, type: 'notification', severity: a.severity, title: a.title, message: a.message ?? '' };
      case 'http_webhook': {
        if (!['GET', 'POST'].includes(a.method ?? 'POST')) err(`${path}.method`, 'invalid');
        let urlOk = str(a.url, 2000) && /^https?:\/\//i.test(a.url);
        if (urlOk) {
          const hostPart = a.url.replace(/^https?:\/\//i, '').split(/[/?#]/)[0];
          if (hostPart.includes('{{')) urlOk = false;
          else { try { if (isBlockedHost(new URL(a.url).hostname)) { err(`${path}.url`, 'blocked_host'); urlOk = true; } } catch { urlOk = false; } }
        }
        if (!urlOk && !errors.some((e) => e.startsWith(`${path}.url`))) err(`${path}.url`, 'invalid');
        const headers = a.headers ?? {};
        if (!isObj(headers) || Object.keys(headers).length > 10 || Object.entries(headers).some(([k, v]) => !HEADER.test(k) || FORBIDDEN_HEADERS.has(k.toLowerCase()) || !str(v, 1000))) err(`${path}.headers`, 'invalid');
        if (a.body !== undefined && JSON.stringify(a.body).length > MAX_ARGS_CHARS) err(`${path}.body`, 'too_long');
        tpl(a.url, `${path}.url`); tpl(a.body, `${path}.body`); tpl(headers, `${path}.headers`);
        return { ...base, type: 'http_webhook', method: a.method ?? 'POST', url: a.url, headers: isObj(headers) ? headers : {}, ...(a.body !== undefined ? { body: a.body } : {}) };
      }
      case 'notify': {
        // Notification via le hub d'intégrations (instance au choix ; vide = instance de notification par défaut).
        if (!SEVERITIES.includes(a.severity)) err(`${path}.severity`, 'invalid');
        if (!str(a.title, 200) || !a.title) err(`${path}.title`, 'required');
        if (!str(a.message ?? '', 2000)) err(`${path}.message`, 'too_long');
        if (!INSTANCE_ID.test(a.instanceId ?? '')) err(`${path}.instanceId`, 'invalid');
        tpl(a.title, `${path}.title`); tpl(a.message, `${path}.message`);
        return { ...base, type: 'notify', instanceId: a.instanceId ?? '', severity: a.severity, title: a.title, message: a.message ?? '' };
      }
      case 'send_email': {
        if (!INSTANCE_ID.test(a.instanceId ?? '')) err(`${path}.instanceId`, 'invalid');
        if (!str(a.to ?? '', 500)) err(`${path}.to`, 'too_long');
        if (!str(a.subject, 200) || !a.subject) err(`${path}.subject`, 'required');
        if (!str(a.body ?? '', 5000)) err(`${path}.body`, 'too_long');
        tpl(a.to, `${path}.to`); tpl(a.subject, `${path}.subject`); tpl(a.body, `${path}.body`);
        return { ...base, type: 'send_email', instanceId: a.instanceId ?? '', to: a.to ?? '', subject: a.subject, body: a.body ?? '', severity: SEVERITIES.includes(a.severity) ? a.severity : 'info' };
      }
      case 'store_file': {
        if (!INSTANCE_ID.test(a.instanceId ?? '')) err(`${path}.instanceId`, 'invalid');
        if (!str(a.filename, 200) || !a.filename || /[\\/\0]/.test(a.filename.replace(/\{\{[^}]*\}\}/g, ''))) err(`${path}.filename`, 'invalid');
        if (!str(a.path ?? '', 200) || String(a.path ?? '').split(/[\\/]/).includes('..')) err(`${path}.path`, 'invalid');
        if (!str(a.content ?? '', 20_000)) err(`${path}.content`, 'too_long');
        if (!FILE_TYPES.includes(a.contentType ?? 'text/plain')) err(`${path}.contentType`, 'invalid');
        tpl(a.filename, `${path}.filename`); tpl(a.path, `${path}.path`); tpl(a.content, `${path}.content`);
        return { ...base, type: 'store_file', instanceId: a.instanceId ?? '', path: a.path ?? '', filename: a.filename, content: a.content ?? '', contentType: a.contentType ?? 'text/plain' };
      }
      case 'generate_report': {
        // Produit un rapport du module report-builder à partir d'un de ses modèles (archive créée, livraison du modèle facultative).
        if (!str(a.templateId, 64) || !a.templateId) err(`${path}.templateId`, 'required');
        if (!INSTANCE_ID.test(a.instanceId ?? '')) err(`${path}.instanceId`, 'invalid');
        else if (rule.enabled && !a.instanceId) err(`${path}.instanceId`, 'required');
        const days = a.periodDays ?? 7;
        if (!Number.isInteger(days) || days < 1 || days > 90) err(`${path}.periodDays`, 'out_of_range');
        return { ...base, type: 'generate_report', instanceId: a.instanceId ?? '', templateId: a.templateId, periodDays: days, includeAiSummary: a.includeAiSummary === true, deliver: a.deliver === true };
      }
      case 'parallel': {
        if (nested) { err(`${path}.type`, 'parallel_nested'); return null; }
        if (!Array.isArray(a.steps) || !a.steps.length || a.steps.length > 10) { err(`${path}.steps`, 'invalid'); return { ...base, type: 'parallel', steps: [] }; }
        return { ...base, type: 'parallel', steps: a.steps.map((s, i) => step(s, `${path}.steps[${i}]`, true)).filter(Boolean) };
      }
      default: err(`${path}.type`, 'invalid'); return null;
    }
  };
  if (!Array.isArray(r.actions) || r.actions.length > MAX_ACTIONS) { err('actions', 'invalid'); rule.actions = []; }
  else { rule.actions = r.actions.map((a, i) => step(a, `actions[${i}]`, false)).filter(Boolean); if (!rule.actions.length && !errors.length) err('actions', 'required'); }
  return { rule, errors };
}

function matchesCatalog(eventType, events) {
  if (eventType.endsWith('.*')) { const p = eventType.slice(0, -1); return [...events].some((e) => e.startsWith(p)); }
  return events.has(eventType);
}

/** Un déclencheur `module_event` correspond-il à un type d'événement ? (exact ou préfixe.*) */
export const eventMatches = (pattern, type) => (pattern.endsWith('.*') ? type.startsWith(pattern.slice(0, -1)) : pattern === type);
