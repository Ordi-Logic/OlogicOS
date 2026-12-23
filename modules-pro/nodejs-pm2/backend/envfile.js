// Édition d'un `.env` en préservant commentaires et ordre. Les valeurs ne sortent jamais sans demande explicite.
import { PmError, MASK, envKey } from './validate.js';

export const MAX_ENV_BYTES = 256 * 1024;
const LINE = /^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_.-]*)(\s*=)/;

/** → blocs { raw } (commentaire, ligne vide…) ou { prefix, key, value, rawValue, tail } ; les guillemets peuvent couvrir plusieurs lignes. */
export function parseEnv(text) {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
  if (lines.at(-1) === '') lines.pop();
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const m = LINE.exec(lines[i]);
    if (!m) { out.push({ raw: lines[i] }); continue; }
    let rest = lines[i].slice(m[0].length);
    const lead = /^[ \t]*/.exec(rest)[0];
    rest = rest.slice(lead.length);
    const quote = ['"', '\'', '`'].includes(rest[0]) ? rest[0] : null;
    let value; let rawValue; let tail;
    if (quote) {
      let j = i; let chunk = rest; let close = chunk.indexOf(quote, 1);
      while (close < 0 && j + 1 < lines.length) { j += 1; chunk += `\n${lines[j]}`; close = chunk.indexOf(quote, 1); }
      if (close < 0) { value = rest; rawValue = rest; tail = ''; } // guillemet non fermé : ligne gardée telle quelle
      else {
        i = j; value = chunk.slice(1, close); rawValue = chunk.slice(0, close + 1); tail = chunk.slice(close + 1);
        if (quote === '"') value = value.replace(/\\n/g, '\n').replace(/\\r/g, '\r');
      }
    } else {
      const c = rest.indexOf('#');
      rawValue = (c < 0 ? rest : rest.slice(0, c)).trimEnd(); value = rawValue; tail = rest.slice(rawValue.length);
    }
    out.push({ prefix: m[1], key: m[2], sep: `${m[3]}${lead}`, value, rawValue, tail });
  }
  return out;
}
const dump = (blocks) => blocks.map((b) => ('raw' in b ? b.raw : `${b.prefix}${b.key}${b.sep}${b.rawValue}${b.tail}`)).join('\n') + (blocks.length ? '\n' : '');

export function formatValue(v) {
  if (typeof v !== 'string' || v.length > 32_768 || v.includes('\0') || v.includes('\r')) throw new PmError('invalid_env_value');
  if (/^[^\s#"'`\\]*$/.test(v)) return v;
  if (!v.includes('\'') && !v.includes('\n')) return `'${v}'`;
  if (!v.includes('"') && !/\\[nr]/.test(v)) return `"${v}"`;
  if (!v.includes('`')) return `\`${v}\``;
  throw new PmError('invalid_env_value');
}

/** { CLÉ: valeur } (dernière occurrence gagnante). */
export const envObject = (text) => Object.fromEntries(parseEnv(text).filter((b) => 'key' in b).map((b) => [b.key, b.value]));
export const listEnv = (text) => Object.entries(envObject(text)).map(([key, value]) => ({ key, value }));
export const maskText = (text) => dump(parseEnv(text).map((b) => ('key' in b && b.value !== '' ? { ...b, rawValue: MASK } : b)));

/** Texte saisi en mode brut : une valeur laissée à `********` reprend celle du fichier actuel. */
export function unmaskText(next, current) {
  const old = new Map(parseEnv(current).filter((b) => 'key' in b).map((b) => [b.key, b.rawValue]));
  return dump(parseEnv(next).map((b) => {
    if (!('key' in b) || b.value !== MASK) return b;
    if (!old.has(b.key)) throw new PmError('masked_value_unknown');
    return { ...b, rawValue: old.get(b.key) };
  }));
}

/** Applique la liste complète souhaitée [{ key, value }] : MASK = inchangé, clé absente = supprimée, nouvelle = ajoutée. */
export function applyEntries(current, entries) {
  const want = new Map();
  for (const e of entries) {
    if (want.has(envKey(e?.key))) throw new PmError('duplicate_env_key');
    want.set(e.key, e.value);
  }
  const blocks = parseEnv(current);
  const last = new Map(blocks.filter((b) => 'key' in b).map((b) => [b.key, b]));
  const out = [];
  for (const b of blocks) {
    if (!('key' in b)) { out.push(b); continue; }
    if (!want.has(b.key) || last.get(b.key) !== b) continue;
    const v = want.get(b.key);
    out.push(v === MASK || v === b.value ? b : { ...b, rawValue: formatValue(v) });
  }
  for (const [key, value] of want) {
    if (last.has(key)) continue;
    if (value === MASK) throw new PmError('masked_value_unknown');
    out.push({ prefix: '', key, sep: '=', value, rawValue: formatValue(value), tail: '' });
  }
  return dump(out);
}

/** Retire d'un texte (journaux) les valeurs du `.env` d'au moins 6 caractères. */
export function redactWith(text, env) {
  let out = String(text);
  for (const v of Object.values(envObject(env)).sort((a, b) => b.length - a.length)) if (v.length >= 6) out = out.replaceAll(v, MASK);
  return out;
}
