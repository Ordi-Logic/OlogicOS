// Coloration syntaxique SQL (PostgreSQL) sans dépendance : un tokenizer minimal qui rend des segments { kind, text }.
// La classe de couleur (jetons `hud-*`) est choisie par le composant ; ici on ne produit que de la structure.
export type Kind = 'keyword' | 'string' | 'number' | 'comment' | 'ident' | 'plain';
export interface Seg { kind: Kind; text: string }

const KEYWORDS = new Set((
  'select from where group by order having limit offset fetch first next rows only with recursive as on using join inner left right full outer cross natural union all intersect except distinct ' +
  'insert into values update set delete returning create alter drop table view index sequence schema database extension function procedure trigger materialized truncate vacuum analyze reindex explain ' +
  'and or not in is null like ilike between exists case when then else end asc desc nulls true false any some array cast default primary key foreign references unique check constraint ' +
  'begin commit rollback savepoint grant revoke show lateral over partition window filter within interval only if'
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
    if (two === '--') { let j = i + 2; while (j < n && sql[j] !== '\n') j++; push('comment', sql.slice(i, j)); i = j; continue; }
    if (two === '/*') {
      let depth = 1; let j = i + 2;
      while (j < n && depth > 0) { if (sql.startsWith('/*', j)) { depth++; j += 2; } else if (sql.startsWith('*/', j)) { depth--; j += 2; } else j++; }
      push('comment', sql.slice(i, j)); i = j; continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n) { if (sql[j] === c) { if (sql[j + 1] === c) { j += 2; continue; } j++; break; } j++; }
      push(c === "'" ? 'string' : 'ident', sql.slice(i, j)); i = j; continue;
    }
    if (c === '$') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i, i + 80));
      if (m) { const end = sql.indexOf(m[0], i + m[0].length); const j = end < 0 ? n : end + m[0].length; push('string', sql.slice(i, j)); i = j; continue; }
    }
    if (/\d/.test(c)) { let j = i + 1; while (j < n && /[\d.eE_]/.test(sql[j])) j++; push('number', sql.slice(i, j)); i = j; continue; }
    if (/[A-Za-z_]/.test(c)) { let j = i + 1; while (j < n && /[A-Za-z0-9_$]/.test(sql[j])) j++; const w = sql.slice(i, j); push(KEYWORDS.has(w.toLowerCase()) ? 'keyword' : 'plain', w); i = j; continue; }
    let j = i + 1;
    while (j < n && !/[\d'"$A-Za-z_-]|\//.test(sql[j])) j++;
    push('plain', sql.slice(i, j)); i = j;
  }
  return out;
}

const BREAK_BEFORE = new Set(['from', 'where', 'group', 'order', 'having', 'limit', 'offset', 'union', 'intersect', 'except', 'join', 'left', 'right', 'inner', 'full', 'cross', 'returning', 'values', 'set']);

/** Mise en forme légère pour l'inspection d'une requête : un saut de ligne avant les clauses majeures (hors littéraux et commentaires). */
export function formatSql(sql: string): string {
  const parts: string[] = [];
  let prevWord = '';
  for (const s of highlight(sql)) {
    if (s.kind === 'keyword' && BREAK_BEFORE.has(s.text.toLowerCase()) && parts.length > 0 && !(prevWord === 'left' || prevWord === 'right' || prevWord === 'inner' || prevWord === 'full' || prevWord === 'cross' || prevWord === 'group' || prevWord === 'order')) {
      const last = parts[parts.length - 1];
      if (!/\n\s*$/.test(last)) parts.push('\n');
    }
    if (s.kind === 'keyword') prevWord = s.text.toLowerCase(); else if (s.text.trim()) prevWord = '';
    parts.push(s.text);
  }
  return parts.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
