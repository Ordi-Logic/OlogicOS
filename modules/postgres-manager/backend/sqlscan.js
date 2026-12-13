// Analyse lexicale du SQL de la console / de l'outil MCP en LECTURE SEULE.
// Un tokenizer (et non des regex) : commentaires imbriqués, 'littéraux', E'…\'…', $tag$…$tag$, "identifiants" sont reconnus comme le fait
// PostgreSQL. Le texte envoyé au serveur est le texte *nettoyé* (commentaires remplacés par un espace, `;` final retiré) : ce qui est validé
// est ce qui part. DÉFENSE EN PROFONDEUR : la garantie est portée par le moteur (BEGIN READ ONLY, une commande par aller-retour, protocole
// étendu = une seule instruction) et, en dernier recours, par un rôle PostgreSQL à moindre privilège.
import { PgErr, MAX_SQL_BYTES, hashSql } from './validate.js';

const bad = (m = 'sql') => new PgErr('invalid_input', m);

/** → tableau de { t: 'ws'|'word'|'string'|'dq'|'dollar'|'number'|'punct'|'comment', v } */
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
    if (c === "'" || c === '"') {
      // E'…' : l'antislash échappe ; ailleurs (standard_conforming_strings = on) il est littéral
      const prev = out[out.length - 1];
      const escaping = c === "'" && prev?.t === 'word' && /^[eE]$/.test(prev.v);
      let j = i + 1; let ok = false;
      while (j < n) {
        if (escaping && sql[j] === '\\') { j += 2; continue; }
        if (sql[j] === c) { if (sql[j + 1] === c) { j += 2; continue; } ok = true; j++; break; }
        j++;
      }
      if (!ok) throw bad('littéral non terminé');
      out.push({ t: c === "'" ? 'string' : 'dq', v: sql.slice(i, j) }); i = j; continue;
    }
    if (c === '$') {
      const m = /^\$([\p{L}_][\p{L}\p{N}_]*)?\$/u.exec(sql.slice(i, i + 80));
      if (m) {
        const end = sql.indexOf(m[0], i + m[0].length);
        if (end < 0) throw bad('littéral non terminé');
        out.push({ t: 'dollar', v: sql.slice(i, end + m[0].length) }); i = end + m[0].length; continue;
      }
      let j = i + 1; while (j < n && /\d/.test(sql[j])) j++;
      out.push({ t: 'number', v: sql.slice(i, j) }); i = j; continue; // paramètre $1
    }
    if (/[\p{L}_]/u.test(c)) { let j = i + 1; while (j < n && /[\p{L}\p{N}_$]/u.test(sql[j])) j++; out.push({ t: 'word', v: sql.slice(i, j) }); i = j; continue; }
    if (/\d/.test(c)) { let j = i + 1; while (j < n && /[\p{L}\p{N}_.]/u.test(sql[j])) j++; out.push({ t: 'number', v: sql.slice(i, j) }); i = j; continue; }
    out.push({ t: 'punct', v: c }); i += 1;
  }
  return out;
}

/** Une instruction de lecture : seuls ces mots d'ouverture sont acceptés. */
const READ_FIRST = new Set(['SELECT', 'WITH', 'VALUES', 'TABLE', 'EXPLAIN', 'SHOW']);

/** Mots interdits n'importe où : CTE modifiantes, SELECT INTO, verrouillage de lignes. */
const FORBIDDEN_WORDS = new Set(['INSERT', 'UPDATE', 'DELETE', 'MERGE', 'INTO', 'TRUNCATE', 'COPY', 'CALL', 'DO', 'LISTEN', 'NOTIFY']);

/**
 * Fonctions utilisables MÊME dans une transaction READ ONLY et pourtant dangereuses (arrêt de session, lecture de fichiers,
 * exécution de SQL dynamique, verrous, DoS). Refusées quand le nom est suivi de « ( » — y compris quoté ("nom"(…)) ou qualifié.
 */
const FORBIDDEN_FN = [
  /^pg_(terminate|cancel)_backend$/, /^pg_reload_conf$/, /^pg_rotate_logfile$/, /^pg_read_(binary_)?file$/, /^pg_ls_/, /^pg_stat_file$/,
  /^pg_stat_reset/, /^pg_sleep/, /^pg_advisory_/, /^pg_try_advisory_/, /^pg_notify$/, /^pg_switch_wal$/, /^pg_create_/, /^pg_drop_/, /^pg_promote$/,
  /^pg_(start|stop)_backup$/, /^pg_backup_/, /^pg_wal_replay_/, /^pg_export_snapshot$/, /^pg_logical_/, /^pg_replication_origin_/, /^pg_file_/,
  /^pg_log_backend_memory_contexts$/, /^pg_import_system_collations$/, /^pg_(un)?lock/, /^pg_copy_/, /^pg_read_server_files$/,
  /^lo_(import|export|create|creat|unlink|put|from_bytea|open|close|read|write|truncate|truncate64|lseek|lseek64|tell|tell64|get)$/, /^lowrite$/, /^loread$/,
  /^dblink/, /^set_config$/, /^nextval$/, /^setval$/,
  // exécutent du SQL dynamique passé en texte : contourneraient la liste ci-dessus
  /^query_to_xml/, /^cursor_to_xml/, /^table_to_xml/, /^schema_to_xml/, /^database_to_xml/,
];

const nameOf = (tok) => (tok.t === 'dq' ? tok.v.slice(1, -1).replaceAll('""', '"') : tok.v).toLowerCase();

/**
 * Valide et nettoie une requête de lecture. → { text, hash }. Lève PgErr('invalid_input') sinon.
 * text : tokens recollés, commentaires → espace, `;` final retiré, une seule instruction.
 */
export function prepareReadOnly(sql) {
  if (typeof sql !== 'string' || !sql.trim()) throw bad('sql vide');
  if (Buffer.byteLength(sql) > MAX_SQL_BYTES) throw bad('sql trop long');
  if (sql.includes('\u0000')) throw bad();
  const toks = tokenize(sql);
  const code = toks.filter((t) => t.t !== 'ws' && t.t !== 'comment');
  // une seule instruction : aucun `;` hors fin de texte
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
    if (tk.t === 'word' && FORBIDDEN_WORDS.has(tk.v.toUpperCase())) throw bad('mot-clé interdit');
    // U&"…" : noms codés par échappement Unicode, qui masqueraient un nom de fonction interdit
    if (tk.t === 'word' && /^u$/i.test(tk.v) && body[k + 1]?.t === 'punct' && body[k + 1].v === '&') throw bad('identifiant Unicode interdit');
    if (tk.t === 'word' || tk.t === 'dq') {
      const next = body[k + 1];
      if (next?.t === 'punct' && next.v === '(' && FORBIDDEN_FN.some((re) => re.test(nameOf(tk)))) throw bad('fonction interdite');
    }
  }
  const text = toks.map((t) => (t.t === 'comment' ? ' ' : t.v)).join('').replace(/[;\s]+$/, '').trim();
  return { text, hash: hashSql(text) };
}
