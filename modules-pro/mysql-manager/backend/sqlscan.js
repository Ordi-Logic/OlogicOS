// Analyse lexicale du SQL de la console / de l'outil MCP en LECTURE SEULE.
// Un tokenizer (et non des regex) : commentaires, 'littéraux' et "littéraux" avec échappement `\`, `identifiants` sont reconnus comme le fait MySQL.
// Le texte envoyé au serveur est le texte *nettoyé* (commentaires remplacés par un espace, `;` final retiré) : ce qui est validé est ce qui part.
// DÉFENSE EN PROFONDEUR : la garantie est portée par le moteur (SET SESSION TRANSACTION READ ONLY + START TRANSACTION READ ONLY, une commande par
// aller-retour, multipleStatements désactivé = une seule instruction) et, en dernier recours, par un compte à moindre privilège.
import { MyErr, MAX_SQL_BYTES, hashSql } from './validate.js';

const bad = (m = 'sql') => new MyErr('invalid_input', m);

/** → tableau de { t: 'ws'|'word'|'string'|'bq'|'number'|'punct'|'comment', v } */
export function tokenize(sql) {
  if (typeof sql !== 'string') throw bad();
  const out = [];
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    const two = sql.slice(i, i + 2);
    if (/\s/.test(c)) { let j = i + 1; while (j < n && /\s/.test(sql[j])) j++; out.push({ t: 'ws', v: sql.slice(i, j) }); i = j; continue; }
    // `-- ` : commentaire seulement si suivi d'un blanc / d'une fin de texte (sinon c'est une double négation)
    if (two === '--' && (i + 2 >= n || /[\s\u0000-\u001f]/.test(sql[i + 2]))) { let j = i + 2; while (j < n && sql[j] !== '\n' && sql[j] !== '\r') j++; out.push({ t: 'comment', v: sql.slice(i, j) }); i = j; continue; }
    if (c === '#') { let j = i + 1; while (j < n && sql[j] !== '\n' && sql[j] !== '\r') j++; out.push({ t: 'comment', v: sql.slice(i, j) }); i = j; continue; }
    if (two === '/*') {
      // /*! … */ et /*M! … */ : commentaires EXÉCUTÉS par le serveur → refusés (ils masqueraient du SQL à l'analyse)
      if (sql[i + 2] === '!' || sql.startsWith('M!', i + 2)) throw bad('commentaire exécutable interdit');
      const end = sql.indexOf('*/', i + 2);
      if (end < 0) throw bad('commentaire non terminé');
      out.push({ t: 'comment', v: sql.slice(i, end + 2) }); i = end + 2; continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1; let ok = false;
      while (j < n) {
        if (c !== '`' && sql[j] === '\\') { j += 2; continue; }
        if (sql[j] === c) { if (sql[j + 1] === c) { j += 2; continue; } ok = true; j++; break; }
        j++;
      }
      if (!ok) throw bad('littéral non terminé');
      out.push({ t: c === '`' ? 'bq' : 'string', v: sql.slice(i, j) }); i = j; continue;
    }
    if (/[\p{L}_$@]/u.test(c)) { let j = i + 1; while (j < n && /[\p{L}\p{N}_$@]/u.test(sql[j])) j++; out.push({ t: 'word', v: sql.slice(i, j) }); i = j; continue; }
    if (/\d/.test(c)) { let j = i + 1; while (j < n && /[\p{L}\p{N}_.]/u.test(sql[j])) j++; out.push({ t: 'number', v: sql.slice(i, j) }); i = j; continue; }
    out.push({ t: 'punct', v: c }); i += 1;
  }
  return out;
}

/** Une instruction de lecture : seuls ces mots d'ouverture sont acceptés. */
const READ_FIRST = new Set(['SELECT', 'WITH', 'VALUES', 'TABLE', 'SHOW', 'EXPLAIN', 'DESCRIBE', 'DESC']);

/** Mots interdits n'importe où : écritures, DDL, contrôle de transaction/session, fichiers, verrous, administration. */
const FORBIDDEN_WORDS = new Set([
  'INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'INTO', 'TRUNCATE', 'LOAD', 'CALL', 'DO', 'HANDLER', 'SET',
  'COMMIT', 'ROLLBACK', 'BEGIN', 'SAVEPOINT', 'LOCK', 'UNLOCK', 'XA', 'USE',
  'CREATE', 'ALTER', 'DROP', 'RENAME', 'OPTIMIZE', 'REPAIR', 'GRANT', 'REVOKE', 'KILL', 'FLUSH', 'RESET', 'PURGE', 'SHUTDOWN', 'INSTALL', 'UNINSTALL',
  'PREPARE', 'EXECUTE', 'DEALLOCATE',
]);
/** INSERT(…) et REPLACE(…) sont aussi des fonctions de chaîne : acceptées seulement quand elles sont directement suivies de « ( ». */
const FN_OR_WORD = new Set(['INSERT', 'REPLACE']);

/** Fonctions utilisables MÊME dans une transaction READ ONLY et pourtant dangereuses (attente, verrous nommés, exécution système, séquences). */
const FORBIDDEN_FN = [
  /^load_file$/, /^sleep$/, /^benchmark$/, /^(get|release|is_free|is_used)_lock$/, /^release_all_locks$/, /^sys_(exec|eval|get|set)$/,
  /^(master|source)_pos_wait$/, /^wait_for_executed_gtid_set$/, /^wait_until_sql_thread_after_gtids$/, /^(next|set)val$/, /^lastval$/,
  /^get_lock/, /^name_const$/, /^user_lock/, /^sys_/, /^lock_/, /^setval$/, /^nextval$/,
];

const nameOf = (tok) => (tok.t === 'bq' ? tok.v.slice(1, -1).replaceAll('``', '`') : tok.v).toLowerCase();

/**
 * Valide et nettoie une requête de lecture. → { text, hash }. Lève MyErr('invalid_input') sinon.
 * text : tokens recollés, commentaires → espace, `;` final retiré, une seule instruction.
 */
export function prepareReadOnly(sql) {
  if (typeof sql !== 'string' || !sql.trim()) throw bad('sql vide');
  if (Buffer.byteLength(sql) > MAX_SQL_BYTES) throw bad('sql trop long');
  if (sql.includes('\u0000')) throw bad();
  const toks = tokenize(sql);
  const code = toks.filter((t) => t.t !== 'ws' && t.t !== 'comment');
  let end = code.length;
  while (end > 0 && code[end - 1].t === 'punct' && code[end - 1].v === ';') end--;
  const body = code.slice(0, end);
  if (!body.length) throw bad('sql vide');
  if (body.some((t) => t.t === 'punct' && t.v === ';')) throw bad('une seule instruction');
  const first = body[0];
  if (first.t !== 'word' && !(first.t === 'punct' && first.v === '(')) throw bad('instruction non autorisée');
  if (first.t === 'word' && !READ_FIRST.has(first.v.toUpperCase())) throw bad('instruction non autorisée');
  for (let k = 0; k < body.length; k++) {
    const tk = body[k];
    if (tk.t === 'word') {
      const up = tk.v.toUpperCase();
      if (FORBIDDEN_WORDS.has(up) && !(FN_OR_WORD.has(up) && body[k + 1]?.t === 'punct' && body[k + 1].v === '(')) throw bad('mot-clé interdit');
      if (up === 'FOR' && /^(SHARE|UPDATE|NO)$/i.test(body[k + 1]?.v ?? '')) throw bad('verrouillage de lignes interdit');
      if (up === 'NEXT' && /^VALUE$/i.test(body[k + 1]?.v ?? '')) throw bad('séquence interdite');
    }
    if (tk.t === 'word' || tk.t === 'bq') {
      const next = body[k + 1];
      if (next?.t === 'punct' && next.v === '(' && FORBIDDEN_FN.some((re) => re.test(nameOf(tk)))) throw bad('fonction interdite');
    }
  }
  const text = toks.map((t) => (t.t === 'comment' ? ' ' : t.v)).join('').replace(/[;\s]+$/, '').trim();
  return { text, hash: hashSql(text) };
}

/** Console en mode écriture (admin) : on ne contrôle que la forme (non vide, bornée, sans commentaire exécutable) ; une seule instruction est imposée par le driver. */
export function prepareWrite(sql) {
  if (typeof sql !== 'string' || !sql.trim()) throw bad('sql vide');
  if (Buffer.byteLength(sql) > MAX_SQL_BYTES) throw bad('sql trop long');
  if (sql.includes('\u0000')) throw bad();
  tokenize(sql); // refuse littéraux/commentaires mal formés et /*! … */
  const text = sql.replace(/[;\s]+$/, '').trim();
  if (!text) throw bad('sql vide');
  return { text, hash: hashSql(text) };
}
