// Coloration syntaxique SQL (MySQL / MariaDB) sans dépendance : un tokenizer minimal qui rend des segments { kind, text }.
// La classe de couleur (jetons `hud-*`) est choisie par le composant ; ici on ne produit que de la structure.
export type Kind = 'keyword' | 'string' | 'number' | 'comment' | 'ident' | 'plain';
export interface Seg { kind: Kind; text: string }

const KEYWORDS = new Set((
  'select from where group by order having limit offset with recursive as on using join inner left right outer cross natural straight_join union all intersect except distinct ' +
  'insert into values update set delete replace create alter drop table view index database schema trigger procedure function event truncate optimize analyze explain describe desc show ' +
  'and or not xor in is null like regexp rlike between exists case when then else end asc true false any some cast default primary key foreign references unique check constraint ' +
  'begin commit rollback start transaction savepoint grant revoke use call do handler lock unlock tables for share duplicate ignore low_priority over partition window interval if'
).split(' '));

/** Découpe `sql` en segments ; la concaténation des `text` redonne exactement `sql`. */
export function highlight(sql: string): Seg[] {
  const out: Seg[] = [];
  const push = (kind: Kind, text: string) => { if (text) out.push({ kind, text }); };
  const n = sql.length;
  let i = 0;
  while (i < n) {
    const c = sql[i];
    const two = sql.slice(i, i + 2);
    if (c === '#' || (two === '--' && (i + 2 >= n || /\s/.test(sql[i + 2])))) { let j = i + 1; while (j < n && sql[j] !== '\n') j++; push('comment', sql.slice(i, j)); i = j; continue; }
    if (two === '/*') { const end = sql.indexOf('*/', i + 2); const j = end < 0 ? n : end + 2; push('comment', sql.slice(i, j)); i = j; continue; }
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < n) {
        if (c !== '`' && sql[j] === '\\') { j += 2; continue; }
        if (sql[j] === c) { if (sql[j + 1] === c) { j += 2; continue; } j++; break; }
        j++;
      }
      push(c === '`' ? 'ident' : 'string', sql.slice(i, Math.min(j, n))); i = Math.min(j, n); continue;
    }
    if (/\d/.test(c)) { let j = i + 1; while (j < n && /[\d.eE_]/.test(sql[j])) j++; push('number', sql.slice(i, j)); i = j; continue; }
    if (/[A-Za-z_@]/.test(c)) { let j = i + 1; while (j < n && /[A-Za-z0-9_$@]/.test(sql[j])) j++; const w = sql.slice(i, j); push(KEYWORDS.has(w.toLowerCase()) ? 'keyword' : 'plain', w); i = j; continue; }
    let j = i + 1;
    while (j < n && !/[\d'"`#A-Za-z_@-]|\//.test(sql[j])) j++;
    push('plain', sql.slice(i, j)); i = j;
  }
  return out;
}

const BREAK_BEFORE = new Set(['from', 'where', 'group', 'order', 'having', 'limit', 'offset', 'union', 'intersect', 'except', 'join', 'left', 'right', 'inner', 'cross', 'values', 'set']);

/** Mise en forme légère pour l'inspection d'une requête : un saut de ligne avant les clauses majeures (hors littéraux et commentaires). */
export function formatSql(sql: string): string {
  const parts: string[] = [];
  let prevWord = '';
  for (const s of highlight(sql)) {
    if (s.kind === 'keyword' && BREAK_BEFORE.has(s.text.toLowerCase()) && parts.length > 0 && !['left', 'right', 'inner', 'cross', 'group', 'order'].includes(prevWord)) {
      const last = parts[parts.length - 1];
      if (!/\n\s*$/.test(last)) parts.push('\n');
    }
    if (s.kind === 'keyword') prevWord = s.text.toLowerCase(); else if (s.text.trim()) prevWord = '';
    parts.push(s.text);
  }
  return parts.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
