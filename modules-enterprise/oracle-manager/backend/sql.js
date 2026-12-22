// Analyse lexicale SQL / PL-SQL pour la console et l'outil MCP.
// Un tokenizer (et non des regex) : commentaires, littéraux 'x', q'[x]', identifiants "x" sont reconnus comme le fait Oracle.
// Le texte exécuté est le texte *nettoyé* : ce qui est validé est ce qui part au serveur. C'est une défense en profondeur :
// la vraie barrière reste la transaction READ ONLY du moteur (connecteur) et un compte à moindre privilège.
import { createHash } from 'node:crypto';
import { OraErr, MAX_SQL_BYTES } from './validate.js';

const bad = (m = 'sql') => new OraErr('invalid_input', m);
const Q_CLOSE = { '[': ']', '(': ')', '{': '}', '<': '>' };

/** → tableau de { t: 'ws'|'word'|'string'|'dq'|'number'|'punct'|'comment', v } */
export function tokenize(sql) {
  if (typeof sql !== 'string') throw bad();
  const out = [];
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    const two = sql.slice(i, i + 2);
    if (/\s/.test(c)) { let j = i + 1; while (j < n && /\s/.test(sql[j])) j++; out.push({ t: 'ws', v: sql.slice(i, j) }); i = j; continue; }
    if (two === '--') { let j = i + 2; while (j < n && sql[j] !== '\n' && sql[j] !== '\r') j++; out.push({ t: 'comment', v: sql.slice(i, j) }); i = j; continue; }
    if (two === '/*') { const e = sql.indexOf('*/', i + 2); if (e < 0) throw bad('commentaire non terminé'); out.push({ t: 'comment', v: sql.slice(i, e + 2) }); i = e + 2; continue; }
    // Littéral à délimiteur libre : q'[…]' / nq'[…]'
    const q = /^[nN]?[qQ]'(.)/su.exec(sql.slice(i, i + 5));
    if (q) {
      const open = q[1]; const close = Q_CLOSE[open] ?? open;
      if (/\s/.test(open)) throw bad('littéral invalide');
      const start = i + q[0].length;
      const e = sql.indexOf(`${close}'`, start);
      if (e < 0) throw bad('littéral non terminé');
      out.push({ t: 'string', v: sql.slice(i, e + 2) }); i = e + 2; continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1; let ok = false;
      while (j < n) {
        if (sql[j] === c) { if (sql[j + 1] === c) { j += 2; continue; } ok = true; j++; break; }
        j++;
      }
      if (!ok) throw bad('littéral non terminé');
      out.push({ t: c === "'" ? 'string' : 'dq', v: sql.slice(i, j) }); i = j; continue;
    }
    if (/[\p{L}_]/u.test(c)) { let j = i + 1; while (j < n && /[\p{L}\p{N}_$#]/u.test(sql[j])) j++; out.push({ t: 'word', v: sql.slice(i, j) }); i = j; continue; }
    if (/\d/.test(c)) { let j = i + 1; while (j < n && /[\p{L}\p{N}_.]/u.test(sql[j])) j++; out.push({ t: 'number', v: sql.slice(i, j) }); i = j; continue; }
    out.push({ t: 'punct', v: c }); i += 1;
  }
  return out;
}

const READ_FORBIDDEN = new Set([
  'INSERT', 'UPDATE', 'DELETE', 'MERGE', 'DROP', 'ALTER', 'CREATE', 'TRUNCATE', 'GRANT', 'REVOKE', 'RENAME', 'COMMENT', 'AUDIT', 'NOAUDIT',
  'FLASHBACK', 'PURGE', 'ANALYZE', 'LOCK', 'EXECUTE', 'EXEC', 'CALL', 'BEGIN', 'DECLARE', 'COMMIT', 'ROLLBACK', 'SAVEPOINT', 'SET', 'INTO',
  'EXPLAIN', 'ASSOCIATE', 'DISASSOCIATE', 'SHUTDOWN', 'STARTUP', 'RECOVER', 'ADMINISTER',
]);
const WRITE_FORBIDDEN = new Set(['SHUTDOWN', 'STARTUP', 'RECOVER', 'ADMINISTER', 'BEGIN', 'DECLARE', 'CALL', 'EXECUTE', 'EXEC', 'GRANT', 'REVOKE', 'AUDIT', 'NOAUDIT', 'ASSOCIATE', 'DISASSOCIATE', 'LOCK', 'FLASHBACK', 'PURGE']);
const PKG_RE = /^(dbms_|utl_|owa_|htp$|sys_context$|apex_)/i;

/** Texte sans commentaires (remplacés par un espace) ; refuse l'entrée vide ou trop grande. */
export function clean(sql) {
  if (typeof sql !== 'string' || !sql.trim() || Buffer.byteLength(sql) > MAX_SQL_BYTES) throw bad('requête vide ou trop longue');
  const toks = tokenize(sql);
  return { toks, text: toks.map((k) => (k.t === 'comment' ? ' ' : k.v)).join('').trim() };
}

const words = (toks) => toks.filter((k) => k.t === 'word').map((k) => k.v.toUpperCase());

/** Une seule instruction : un `;` final est toléré (retiré), toute autre occurrence est refusée. */
function single(sql) {
  const { toks, text } = clean(sql);
  const sig = toks.filter((k) => k.t !== 'ws' && k.t !== 'comment');
  let last = sig.length - 1;
  while (last >= 0 && sig[last].t === 'punct' && sig[last].v === ';') last--;
  const body = sig.slice(0, last + 1);
  if (!body.length) throw bad();
  if (body.some((k) => k.t === 'punct' && (k.v === ';' || k.v === '\\' || k.v === '@'))) throw bad('instruction unique requise'); // '@' : lien de base de données
  const out = text.replace(/[;\s]+$/, '');
  return { toks: body, text: out };
}

/** Lecture seule : SELECT ou WITH, aucun mot-clé de modification, aucun paquet DBMS_/UTL_. */
export function checkReadOnly(sql) {
  const { toks, text } = single(sql);
  const w = words(toks);
  if (!['SELECT', 'WITH'].includes(w[0])) throw bad('SELECT ou WITH uniquement');
  if (w.some((x) => READ_FORBIDDEN.has(x) || PKG_RE.test(x))) throw bad('instruction non autorisée en lecture seule');
  return { text, hash: hashOf(text) };
}

/** Écriture : une instruction, hors PL/SQL, opérations d'instance/sécurité et paquets système. */
export function checkWrite(sql) {
  const { toks, text } = single(sql);
  const w = words(toks);
  if (w.some((x) => WRITE_FORBIDDEN.has(x) || PKG_RE.test(x))) throw bad('instruction non autorisée');
  if (w[0] === 'ALTER' && ['SYSTEM', 'DATABASE', 'USER', 'PLUGGABLE', 'PROFILE', 'ROLE'].includes(w[1])) throw bad('instruction non autorisée');
  if (w[0] === 'DROP' && ['DATABASE', 'USER', 'PLUGGABLE', 'PROFILE', 'ROLE'].includes(w[1])) throw bad('instruction non autorisée');
  return { text, hash: hashOf(text) };
}

export const hashOf = (text) => createHash('sha256').update(text).digest('hex').slice(0, 12);
