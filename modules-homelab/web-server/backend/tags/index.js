// Moteur de remplacement de balises `<ol-…>` dans les pages HTML servies. Registre extensible : { nom: { render(attrs, rc) → { html } } }.
// Aucune balise inconnue n'est touchée ; une balise en erreur est remplacée par un bloc inerte portant un code générique.
import { olData } from './ol-data.js';
export { safeJson } from './json.js';

export const TAGS = { 'ol-data': olData };

const ATTR = '\\s+[A-Za-z][\\w.:-]*\\s*=\\s*(?:"[^"]*"|\'[^\']*\')';
const TAG_RE = new RegExp(`<(ol-[a-z][a-z0-9-]*)((?:${ATTR})*)\\s*\\/?>(?:\\s*</\\1>)?`, 'g');
const ATTR_RE = /([A-Za-z][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const ENT = { '&quot;': '"', '&#39;': "'", '&lt;': '<', '&gt;': '>', '&amp;': '&' };
const decode = (s) => s.replace(/&(?:quot|#39|lt|gt|amp);/g, (m) => ENT[m]);

export function parseAttrs(src) {
  const out = {};
  for (const m of src.matchAll(ATTR_RE)) out[m[1].toLowerCase()] = decode(m[2] ?? m[3] ?? '');
  return out;
}

export const errorBlock = (id, code) => `<script type="application/json" id="${/^[A-Za-z][\w-]{0,40}$/.test(id ?? '') ? id : 'data'}" data-error="${/^[A-Z_]{2,40}$/.test(code) ? code : 'DB_ERROR'}">null</script>`;

/**
 * Remplace toutes les balises connues. `rc` = contexte de requête { query: URLSearchParams, segs, user, …deps des balises }.
 * Retourne { html, count, errors }. Au plus `maxTags` balises ; 4 évaluations en parallèle.
 */
export async function renderTags(html, rc, { maxTags = 20, registry = TAGS } = {}) {
  const found = [];
  for (const m of html.matchAll(TAG_RE)) if (registry[m[1]]) found.push({ at: m.index, len: m[0].length, name: m[1], attrs: parseAttrs(m[2]) });
  if (!found.length) return { html, count: 0, errors: 0 };
  let errors = 0;
  const results = new Array(found.length);
  const work = found.map((f, i) => async () => {
    if (i >= maxTags) { results[i] = errorBlock(f.attrs.var, 'TOO_MANY_TAGS'); errors++; return; }
    try { results[i] = (await registry[f.name].render(f.attrs, rc)).html; } catch (e) { errors++; results[i] = errorBlock(f.attrs.var, typeof e?.code === 'string' ? e.code : 'DB_ERROR'); rc.onError?.(f.name, e); }
  });
  for (let i = 0; i < work.length; i += 4) await Promise.all(work.slice(i, i + 4).map((w) => w()));
  let out = ''; let last = 0;
  found.forEach((f, i) => { out += html.slice(last, f.at) + results[i]; last = f.at + f.len; });
  return { html: out + html.slice(last), count: found.length, errors };
}
