// API REST du site : endpoints explicites (liste blanche), toujours derrière l'authentification du site (jamais publique).
// Lecture en lecture seule garantie par le moteur quand il le permet ; écriture = une ligne par clé épinglée (voir data-config.js).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { buildSelect, buildWrite, findTable } from './query-builder.js';
import { makeResolver } from './tags/ol-data.js';
import { buildOpenApi } from './openapi.js';
import { readBody } from './site.js';
import { DslError } from './where-dsl.js';

const STATUS = { PARAM_MISSING: 400, PARAM_INVALID: 400, WHERE_INVALID: 400, BODY_INVALID: 400, DB_TIMEOUT: 504, DB_UNAVAILABLE: 503, DB_SOURCE_NOT_FOUND: 503, DB_ERROR: 502 };
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const DOCS_CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const ASSETS = { 'swagger-ui.css': 'text/css; charset=utf-8', 'swagger-ui-bundle.js': 'text/javascript; charset=utf-8' };

let assetDir = null;
const assetCache = new Map();
function asset(name) {
  if (!ASSETS[name]) return null;
  if (!assetCache.has(name)) {
    try { assetDir ??= path.dirname(createRequire(import.meta.url).resolve('swagger-ui-dist/package.json')); assetCache.set(name, fs.readFileSync(path.join(assetDir, name))); } catch { return null; }
  }
  return assetCache.get(name);
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function createApi({ access, emit = () => {}, limiter }) {
  const json = (send, status, body, headers = {}) => send(status, JSON.stringify(body), { ...JSON_HEADERS, ...headers });
  const fail = (send, status, code, headers) => json(send, status, { error: code }, headers);

  function match(cfg, method, segs) {
    let pathMatched = false;
    for (const ep of cfg.apiEndpoints) {
      if (ep.segs.length !== segs.length) continue;
      const vars = {}; let ok = true;
      for (let i = 0; i < segs.length && ok; i++) { if (ep.segs[i].startsWith(':')) vars[ep.segs[i].slice(1)] = segs[i]; else ok = ep.segs[i] === segs[i]; }
      if (!ok) continue;
      pathMatched = true;
      if (ep.method === method) return { ep, vars };
    }
    return { pathMatched };
  }

  async function docs(cfg, sub, { send, req, lang, title }) {
    if (!cfg.apiDocs || !['GET', 'HEAD'].includes(req.method)) return fail(send, 404, 'NOT_FOUND');
    if (sub[0] === 'openapi.json' && sub.length === 1) return json(send, 200, buildOpenApi(cfg, { title, lang }));
    if (sub[0] !== 'docs') return fail(send, 404, 'NOT_FOUND');
    const hdr = { 'content-security-policy': DOCS_CSP, 'cache-control': 'private, max-age=3600' };
    if (sub.length === 1) {
      const p = `${cfg.apiPrefix}/docs`;
      const html = `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>${esc(title)}</title><link rel="stylesheet" href="${p}/swagger-ui.css"></head><body><div id="swagger-ui"></div><script src="${p}/swagger-ui-bundle.js"></script><script src="${p}/init.js"></script></body></html>`;
      return send(200, html, { ...hdr, 'content-type': 'text/html; charset=utf-8' });
    }
    if (sub.length === 2 && sub[1] === 'init.js') {
      const js = `window.ui=SwaggerUIBundle({url:${JSON.stringify(`${cfg.apiPrefix}/openapi.json`)},dom_id:'#swagger-ui',persistAuthorization:false,requestInterceptor:function(r){r.headers['X-Requested-With']='swagger-ui';return r;}});`;
      return send(200, js, { ...hdr, 'content-type': 'text/javascript; charset=utf-8' });
    }
    const buf = sub.length === 2 ? asset(sub[1]) : null;
    if (!buf) return fail(send, 404, 'NOT_FOUND');
    return send(200, req.method === 'HEAD' ? '' : buf, { ...hdr, 'content-type': ASSETS[sub[1]], 'content-length': buf.length });
  }

  return {
    /** `segs` = segments décodés du chemin SANS le préfixe. Appelé APRÈS l'authentification du site (jamais pour un chemin public). */
    async handle({ cfg, req, url, segs, user, via, ip, send, lang = 'fr', title = 'API' }) {
      if (via === 'link') return fail(send, 401, 'UNAUTHORIZED'); // un lien signé de fichier n'ouvre jamais l'API
      if (!limiter.hit(ip, cfg.apiRateLimitPerMin)) return fail(send, 429, 'RATE_LIMITED', { 'retry-after': '60' });
      if (segs.length === 0) return fail(send, 404, 'NOT_FOUND');
      if (['openapi.json', 'docs'].includes(segs[0])) return docs(cfg, segs, { send, req, lang, title });
      const method = req.method === 'HEAD' ? 'GET' : req.method;
      const { ep, vars, pathMatched } = match(cfg, method, segs);
      if (!ep) return pathMatched ? fail(send, 405, 'METHOD_NOT_ALLOWED') : fail(send, 404, 'NOT_FOUND');
      const write = ep.op === 'insert' || ep.op === 'update' || ep.op === 'delete';
      let data;
      if (write) {
        // Défense CSRF : JSON obligatoire (impose un préliminaire CORS) + en-tête personnalisé quand l'identification est portée par le navigateur (Basic, cookie).
        if (ep.op !== 'delete' && !/^application\/json\b/i.test(String(req.headers['content-type'] ?? ''))) return fail(send, 415, 'UNSUPPORTED_MEDIA_TYPE');
        if (via !== 'token' && !req.headers['x-requested-with']) return fail(send, 403, 'CSRF');
        if (ep.op !== 'delete') {
          const raw = await readBody(req, cfg.apiBodyMaxBytes);
          if (raw === null) return fail(send, 413, 'PAYLOAD_TOO_LARGE');
          try { data = JSON.parse(raw); } catch { return fail(send, 400, 'BODY_INVALID'); }
        }
      }
      try {
        const db = cfg.apiDb;
        const table = findTable(db.tables, ep.table);
        const engine = await access.engineOf(db);
        const resolve = makeResolver({ query: url.searchParams, pathParams: vars, user }, ep.defaults);
        if (ep.op === 'list' || ep.op === 'get') {
          const offset = url.searchParams.get('offset') ?? 0;
          const limit = ep.op === 'list' ? (url.searchParams.get('limit') ?? Math.min(ep.maxLimit, 100)) : 1;
          const plan = buildSelect({ engine, table, fields: ep.fields, where: ep.where, order: ep.order, offset: ep.op === 'get' ? 0 : offset, limit, one: ep.op === 'get', maxRows: ep.maxLimit, resolve });
          const { rows } = await access.run(db, plan);
          if (ep.op === 'get') return rows[0] ? json(send, 200, { data: rows[0] }) : fail(send, 404, 'NOT_FOUND');
          return json(send, 200, { data: rows, meta: { offset: Number(offset), limit: Number(limit), count: rows.length } });
        }
        const plan = buildWrite({ engine, op: ep.op, table, data, where: ep.where, writable: ep.body, resolve });
        const r = await access.run(db, plan);
        const n = r.matched ?? r.affected ?? 0;
        emit('api_write', { endpoint: ep.id, op: ep.op, table: ep.table, user: user ? String(user) : null, affected: n });
        if (ep.op === 'insert') return json(send, 201, { data: r.rows?.[0] ?? null, affected: n });
        if (!n) return fail(send, 404, 'NOT_FOUND');
        return json(send, 200, ep.op === 'update' ? { data: r.rows?.[0] ?? null, affected: n } : { deleted: n });
      } catch (e) {
        const code = e instanceof DslError || typeof e?.code === 'string' ? e.code : 'DB_ERROR';
        const status = STATUS[code];
        if (status) return fail(send, status, code);
        return fail(send, 500, 'API_CONFIG'); // table/colonne/moteur incohérents avec la configuration : jamais de détail
      }
    },
  };
}
