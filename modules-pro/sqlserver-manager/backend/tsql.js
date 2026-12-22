// Analyse lexicale T-SQL pour la console et l'outil MCP.
// Un tokenizer (et non des regex) : les commentaires, littéraux 'x', identifiants [x] / "x" sont reconnus comme le fait SQL Server
// (commentaires de bloc imbriqués inclus). Le texte exécuté est le texte *nettoyé* : ce qui est validé est ce qui part au serveur.
// C'est une défense en profondeur : la vraie barrière reste un compte SQL à moindre privilège.
import { createHash } from 'node:crypto';
import { SqlErr, MAX_SQL_BYTES } from './validate.js';

const bad = (m = 'sql') => new SqlErr('invalid_input', m);

/** → tableau de { t: 'ws'|'word'|'string'|'bracket'|'dq'|'number'|'punct'|'comment', v } */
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
    if (two === '/*') {
      let depth = 1; let j = i + 2;
      while (j < n && depth > 0) {
        if (sql.startsWith('/*', j)) { depth++; j += 2; } else if (sql.startsWith('*/', j)) { depth--; j += 2; } else j++;
      }
      if (depth > 0) throw bad('commentaire non terminé');
      out.push({ t: 'comment', v: sql.slice(i, j) }); i = j; continue;
    }
    if (c === "'" || c === '"' || c === '[') {
      const close = c === '[' ? ']' : c;
      let j = i + 1; let ok = false;
      while (j < n) {
        if (sql[j] === close) { if (sql[j + 1] === close) { j += 2; continue; } ok = true; j++; break; }
        j++;
      }
      if (!ok) throw bad('littéral non terminé');
      out.push({ t: c === "'" ? 'string' : c === '"' ? 'dq' : 'bracket', v: sql.slice(i, j) }); i = j; continue;
    }
    if (/[\p{L}_@#]/u.test(c)) { let j = i + 1; while (j < n && /[\p{L}\p{N}_@#$]/u.test(sql[j])) j++; out.push({ t: 'word', v: sql.slice(i, j) }); i = j; continue; }
    if (/\d/.test(c)) { let j = i + 1; while (j < n && /[\p{L}\p{N}_.]/u.test(sql[j])) j++; out.push({ t: 'number', v: sql.slice(i, j) }); i = j; continue; }
    out.push({ t: 'punct', v: c }); i += 1;
  }
  return out;
}

const READ_FORBIDDEN = new Set([
  'INSERT', 'UPDATE', 'DELETE', 'MERGE', 'DROP', 'ALTER', 'CREATE', 'TRUNCATE', 'GRANT', 'REVOKE', 'DENY', 'BACKUP', 'RESTORE', 'SHUTDOWN', 'RECONFIGURE',
  'EXEC', 'EXECUTE', 'DBCC', 'KILL', 'USE', 'DECLARE', 'SET', 'WAITFOR', 'BULK', 'INTO', 'GO', 'BEGIN', 'COMMIT', 'ROLLBACK', 'SAVE', 'TRAN', 'TRANSACTION',
  'PRINT', 'RAISERROR', 'THROW', 'IF', 'WHILE', 'GOTO', 'RETURN', 'CHECKPOINT', 'LOAD', 'REVERT', 'OPEN', 'CLOSE', 'DEALLOCATE', 'READTEXT', 'WRITETEXT', 'UPDATETEXT',
  'OPENROWSET', 'OPENQUERY', 'OPENDATASOURCE', 'OPENXML', 'ENABLE', 'DISABLE', 'OUTPUT',
]);
const WRITE_FORBIDDEN = new Set(['KILL', 'SHUTDOWN', 'RECONFIGURE', 'GO', 'OPENROWSET', 'OPENQUERY', 'OPENDATASOURCE', 'BULK', 'RESTORE', 'BACKUP']);
const WRITE_FORBIDDEN_RE = /^(xp_|sp_configure$|sp_addsrvrolemember$|sp_addlinkedserver$|sp_addlinkedsrvlogin$|sp_oa)/i;

/** Texte sans commentaires (remplacés par un espace) ; refuse l'entrée vide ou trop grande. */
export function clean(sql) {
  if (typeof sql !== 'string' || !sql.trim() || Buffer.byteLength(sql) > MAX_SQL_BYTES) throw bad('requête vide ou trop longue');
  const toks = tokenize(sql);
  return { toks, text: toks.map((k) => (k.t === 'comment' ? ' ' : k.v)).join('').trim() };
}

const significant = (toks) => toks.filter((k) => k.t !== 'ws' && k.t !== 'comment');
const wordsUp = (toks) => significant(toks).filter((k) => k.t === 'word').map((k) => k.v.toUpperCase());

/**
 * Mode lecture seule : une seule instruction SELECT / WITH, aucun mot-clé de modification, d'exécution ou de contrôle de transaction.
 * (`SELECT … DELETE …` sans point-virgule est une suite d'instructions valide en T-SQL : d'où la liste de mots interdits, pas seulement le premier mot.)
 */
export function checkReadOnly(sql) {
  const { toks, text } = clean(sql);
  const sig = significant(toks);
  const first = sig[0];
  if (!first || first.t !== 'word' || !['SELECT', 'WITH'].includes(first.v.toUpperCase())) throw new SqlErr('read_only', 'SELECT/WITH uniquement');
  const semis = sig.reduce((a, k, i) => (k.t === 'punct' && k.v === ';' ? [...a, i] : a), []);
  if (semis.some((i) => i !== sig.length - 1)) throw new SqlErr('read_only', 'une seule instruction');
  const words = wordsUp(toks);
  for (const w of words) {
    if (READ_FORBIDDEN.has(w) || /^(XP_|SP_)/.test(w)) throw new SqlErr('read_only', 'mot-clé interdit');
  }
  const up = sig.filter((k) => k.t === 'word').map((k) => k.v.toUpperCase());
  for (let i = 0; i < up.length - 1; i++) if (up[i] === 'NEXT' && up[i + 1] === 'VALUE') throw new SqlErr('read_only', 'NEXT VALUE FOR modifie une séquence');
  return { text: text.replace(/;\s*$/, ''), hash: hashOf(text) };
}

/** Mode lecture-écriture (admin) : le T-SQL est permis, sauf KILL / SHUTDOWN / xp_* / serveurs liés / GO (pas de route générique pour ça). */
export function checkWrite(sql) {
  const { toks, text } = clean(sql);
  for (const w of wordsUp(toks)) {
    if (WRITE_FORBIDDEN.has(w) || WRITE_FORBIDDEN_RE.test(w)) throw new SqlErr('invalid_input', 'instruction interdite');
  }
  return { text, hash: hashOf(text) };
}

export const hashOf = (text) => createHash('sha256').update(text).digest('hex').slice(0, 12);
