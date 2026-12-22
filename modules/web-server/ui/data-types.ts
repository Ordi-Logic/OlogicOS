// Types et utilitaires partagés des onglets « Modèles & données » et « API » (la validation de référence reste côté serveur).
export interface TableDef { name: string; columns: string[]; key?: string }
export interface DbDef { alias?: string; dbInstanceId: string; database?: string; maxRows: number; timeoutMs: number; tables: TableDef[] }
export interface EndpointDef { id: string; method: string; op: 'list' | 'get' | 'insert' | 'update' | 'delete'; path: string; table: string; where: string; fields: string; order: string; maxLimit: number; body: string[]; summary: string }

export const emptyDb = (alias?: string): DbDef => ({ ...(alias !== undefined ? { alias } : {}), dbInstanceId: '', database: '', maxRows: 100, timeoutMs: 3000, tables: [] });

/** JSON enregistré dans un champ texte de l'instance → valeur (tolérant : champ absent ou invalide → défaut). */
export function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

export const METHODS_OF: Record<EndpointDef['op'], string[]> = { list: ['GET'], get: ['GET'], insert: ['POST'], update: ['PUT', 'PATCH'], delete: ['DELETE'] };
export const OPS: EndpointDef['op'][] = ['list', 'get', 'insert', 'update', 'delete'];

/** Valeur d'un attribut HTML entre guillemets doubles. */
export const attr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

export type Cond = { col: string; op: string; value: string };
export const COND_OPS = ['=', '!=', '<', '<=', '>', '>=', 'LIKE', 'IN', 'IS NULL', 'IS NOT NULL'];

const lit = (v: string) => {
  const s = v.trim();
  if (s.startsWith(':')) return s;
  if (/^-?\d+(\.\d+)?$/.test(s)) return s;
  if (s === 'true' || s === 'false') return s;
  return `'${s.replace(/'/g, "''")}'`;
};

/** Conditions du générateur → expression `where` (jointes par AND). */
export function buildWhere(conds: Cond[]): string {
  return conds.filter((c) => c.col && (c.op.startsWith('IS') || c.value.trim() !== '')).map((c) => {
    if (c.op.startsWith('IS')) return `${c.col} ${c.op}`;
    if (c.op === 'IN') return `${c.col} IN (${c.value.split(',').map((x) => lit(x)).join(', ')})`;
    return `${c.col} ${c.op} ${lit(c.value)}`;
  }).join(' AND ');
}
