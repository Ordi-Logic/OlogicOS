import type { AppDetail, InstanceMap, Issue, LinkableModule, Method, ModuleField, Param, Recipe, RecipeDoc, Text, Value } from '../api';
import { METHODS } from '../api';

export type Step = 'general' | 'params' | 'platforms' | 'instance' | 'review';
export const STEPS: Step[] = ['general', 'params', 'platforms', 'instance', 'review'];
export const ICONS = ['box', 'server', 'database', 'globe', 'activity', 'layers', 'cpu', 'shield', 'monitor', 'folder', 'file', 'mail', 'home', 'key', 'printer', 'wifi', 'sliders', 'star'];
export const KEY = /^[A-Za-z][A-Za-z0-9]{0,30}$/;
export const EMPTY: RecipeDoc = { name: { fr: '', en: '' }, description: { fr: '', en: '' }, icon: 'box', category: 'custom', moduleId: null, status: 'draft', recipe: {} };
export const toDoc = (e: AppDetail): RecipeDoc => ({ name: e.name, description: e.description, icon: e.icon, category: e.category, moduleId: e.moduleId, status: e.status, recipe: e.recipe });

/** Bloc de départ de chaque plateforme, juste assez rempli pour montrer ce qui est attendu. */
export const blank = (m: Method): object => ({
  docker: { image: '', tag: 'latest', ready: { type: 'none' } },
  compose: { yaml: 'services:\n  app:\n    image: \n    restart: unless-stopped\n    ports:\n      - "${PORT}:80"\n', env: {}, ready: { type: 'none' } },
  native: { apt: { packages: [] }, ready: { type: 'none' } },
  windows: { installer: { url: '', sha256: '', type: 'msi', args: [] }, ready: { type: 'none' } },
}[m]);

export const both = (v: string): Text => ({ fr: v, en: v });
/** Première clé libre : `port`, `port2`, `port3`… */
export function freeKey(taken: string[], base: string): string { let k = base; for (let i = 2; taken.includes(k); i++) k = `${base}${i}`; return k; }
export const numericParams = (r: Recipe) => (r.params ?? []).filter((p) => p.type === 'number');
/** Ajoute un paramètre « port » dont le défaut est le port du service ; retourne la recette et la clé créée. */
export function addPort(r: Recipe, port: number): { recipe: Recipe; key: string } {
  const key = freeKey((r.params ?? []).map((p) => p.key), 'port');
  const p: Param = { key, type: 'number', label: both('Port'), default: port, min: 1, max: 65535 };
  return { key, recipe: { ...r, params: [...(r.params ?? []), p] } };
}

const deep = (v: unknown, fn: (s: string) => string): unknown => (typeof v === 'string' ? fn(v) : Array.isArray(v) ? v.map((x) => deep(x, fn)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x, fn)])) : v);
/** Renomme un paramètre ou un secret partout où la recette l'utilise. */
export function renameKey(r: Recipe, kind: 'param' | 'secret', from: string, to: string): Recipe {
  const re = new RegExp(`\\{\\{\\s*${kind}\\.${from}\\s*\\}\\}`, 'g');
  const out = deep(r, (s) => s.replace(re, `{{${kind}.${to}}}`)) as Recipe;
  if (kind === 'secret') { out.generated = out.generated?.map((g) => (g.key === from ? { ...g, key: to } : g)); return out; }
  const sw = (k: string | undefined) => (k === from ? to : k) as string;
  out.params = out.params?.map((p) => (p.key === from ? { ...p, key: to } : p));
  if (out.docker?.ports) out.docker.ports = out.docker.ports.map((p) => ({ ...p, key: sw(p.key) }));
  if (out.windows?.openPorts) out.windows.openPorts = out.windows.openPorts.map(sw);
  for (const m of METHODS) { const rd = out[m]?.ready; if (rd?.portKey) rd.portKey = sw(rd.portKey); }
  out.postDeploy = out.postDeploy?.map((s) => ('portKey' in s ? { ...s, portKey: sw(s.portKey as string) } : s));
  return out;
}

/** Correspondance proposée entre la recette et les champs du module lié. */
export function guessMap(fields: ModuleField[], r: Recipe): InstanceMap {
  const out: InstanceMap = {};
  const port = numericParams(r).find((p) => /port/i.test(p.key))?.key ?? numericParams(r)[0]?.key;
  const secret = r.generated?.[0]?.key;
  for (const f of fields) {
    const k = f.key.toLowerCase();
    if (k === 'instancename') out[f.key] = '{{name}}';
    else if (f.type === 'url' || /^(base)?url$/.test(k)) out[f.key] = `http://{{host}}${port ? `:{{param.${port}}}` : ''}`;
    else if (k === 'host' || k === 'hostname') out[f.key] = '{{host}}';
    else if (k === 'port' && port) out[f.key] = `{{param.${port}}}`;
    else if (k === 'username' && f.required) out[f.key] = r.username || 'admin';
    else if (f.secret && f.required && secret && /password|passwd/.test(k)) out[f.key] = `{{secret.${secret}}}`;
  }
  return out;
}
/** Champs obligatoires du module que la recette ne remplit pas. */
export const missingFields = (m: LinkableModule | undefined, map: InstanceMap | undefined): ModuleField[] => (m?.fields ?? []).filter((f) => f.required && f.default === null && !(f.key in (map ?? {})));

/** Variables `${NOM}` lues par le YAML Compose (sans valeur par défaut) et absentes de la liste. */
export function missingEnv(yaml: string, env: Record<string, string> = {}): string[] {
  const out = new Set<string>();
  for (const m of yaml.replace(/\$\$/g, '').matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)(:?-)?/g)) if (!m[2] && !(m[1]! in env)) out.add(m[1]!);
  return [...out];
}

export interface Variable { value: string; label: string }
export interface VarNames { name: string; host: string }
export const variables = (r: Recipe, names: VarNames, lng: string): Variable[] => [
  { value: '{{name}}', label: names.name }, { value: '{{host}}', label: names.host },
  ...(r.params ?? []).filter((p) => p.key).map((p) => ({ value: `{{param.${p.key}}}`, label: `${(lng.startsWith('en') ? p.label?.en : p.label?.fr) || p.key} (${p.key})` })),
  ...(r.generated ?? []).filter((g) => g.key).map((g) => ({ value: `{{secret.${g.key}}}`, label: `🔒 ${g.key}` })),
];

/** Étape de l'éditeur où corriger une erreur. */
export function stepOf(path: string): Step {
  const [a, b] = path.split('/');
  if (a === 'params' || a === 'generated') return 'params';
  if (a === 'instanceMap' || b === 'instanceMap' || a === 'draft') return 'instance';
  if (['docker', 'compose', 'native', 'windows', 'lxc', 'postDeploy', ''].includes(a ?? '')) return 'platforms';
  return 'general';
}
/** Une même erreur de schéma est signalée une fois par chemin. */
export const uniqueIssues = (list: Issue[]) => [...new Map(list.map((i) => [`${i.path}|${i.code}|${i.detail}`, i])).values()];

// ---------- Export / import ----------
const FORMAT = 'ologicos-app-recipe';
export const exportDoc = (d: RecipeDoc) => { const { status: _s, ...doc } = d; return JSON.stringify({ format: FORMAT, version: 1, ...doc }, null, 2); };
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
const txt = (v: unknown, max: number): Text => { const o = (v ?? {}) as Record<string, unknown>; return { fr: str(o.fr, max), en: str(o.en, max) }; };
/** Fichier importé → brouillon. Lève si ce n'est pas une recette ; le contenu est vérifié par le serveur. */
export function importDoc(raw: string): RecipeDoc {
  const d = JSON.parse(raw) as Record<string, unknown>;
  if (d?.format !== FORMAT || d.version !== 1 || !d.recipe || typeof d.recipe !== 'object' || Array.isArray(d.recipe)) throw new Error('IMPORT_INVALID');
  const moduleId = str(d.moduleId, 32);
  return { name: txt(d.name, 80), description: txt(d.description, 300), icon: /^[A-Za-z0-9-]{1,40}$/.test(str(d.icon, 40)) ? str(d.icon, 40) : 'box', category: str(d.category, 40) || 'custom', moduleId: /^[a-z][a-z0-9-]{1,31}$/.test(moduleId) ? moduleId : null, status: 'draft', recipe: d.recipe as Recipe };
}
export type { Value };
