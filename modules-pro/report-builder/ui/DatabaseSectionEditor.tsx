import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass } from '@ologicos/sdk';
import { api } from './api';
import { DataTable } from './Paper';
import './print.css';
import {
  DB_FILTER_OPS, DB_FORMATS, DB_OPERATIONS,
  type DbAggregation, type DbColumn, type DbFilter, type DbGroup, type DbInstance, type DbMode, type DbQuery, type DbSchema, type DbSectionConfig, type DbSort, type Doc, type Lang,
} from './types';

const VISUAL: DbMode[] = ['table', 'find'];
export const emptyDatabaseConfig = (): DbSectionConfig => ({
  source: { moduleId: '', instanceId: '', database: '' },
  query: { mode: 'table', whereFilters: [] }, columns: [], groupBy: [], aggregations: [], sortBy: [], summaryOnly: false, maxRows: 5000,
});

const isJson = (text: string | undefined, array: boolean) => {
  try { const v: unknown = JSON.parse(text ?? ''); return array ? Array.isArray(v) : !!v && typeof v === 'object' && !Array.isArray(v); } catch { return false; }
};
function isQueryComplete(c: Partial<DbSectionConfig>): boolean {
  const q = c.query; const s = c.source;
  if (!q || !s?.moduleId || !s.instanceId || !s.database) return false;
  switch (q.mode) {
    case 'table': return !!q.name && (s.moduleId === 'mysql-manager' || !!q.schema);
    case 'sql': return /^\s*(select|with)\b/i.test(q.sql ?? '');
    case 'find': return !!q.collection && isJson(q.filterJson || '{}', false);
    case 'aggregate': return !!q.collection && isJson(q.aggregationPipeline, true);
    default: return false;
  }
}
/** Assez renseignée pour être envoyée au serveur (aperçu, enregistrement) ; le serveur revalide tout. */
export function isDatabaseConfigComplete(config: unknown): boolean {
  const c = config as Partial<DbSectionConfig>;
  return isQueryComplete(c) && !!c.columns?.length && (!c.summaryOnly || !!c.groupBy?.length)
    && (c.query?.whereFilters ?? []).every((f) => f.op === 'isNull' || f.op === 'notNull' || f.value !== undefined);
}

function formatFor(type: string): DbColumn['format'] {
  if (/bool|^bit$/i.test(type)) return 'boolean';
  if (/timestamp|datetime/i.test(type)) return 'datetime';
  if (/date/i.test(type)) return 'date';
  if (/interval|point/i.test(type)) return 'text';
  if (/int|numeric|decimal|float|double|real|money|number/i.test(type)) return 'number';
  return 'text';
}

const Field = ({ label, children }: { label: string; children: ReactNode }) => <label className="flex min-w-0 flex-col gap-1 text-xs text-hud-muted">{label}{children}</label>;
const Step = ({ n, title, children }: { n: number; title: string; children: ReactNode }) => (
  <fieldset className="flex min-w-0 flex-col gap-2 rounded-md border border-hud-border p-2">
    <legend className="px-1 text-xs uppercase tracking-wider text-hud-primary">{n}. {title}</legend>
    {children}
  </fieldset>
);

const errorCode = (e: unknown) => String((e as { body?: { error?: string } }).body?.error ?? 'error');

/** Charge un niveau du schéma (bases, objets ou champs) ; `key` null = rien à charger. */
function useSchemaLevel(key: string | null, load: () => Promise<DbSchema>) {
  const [state, setState] = useState<{ data: DbSchema | null; error: string | null }>({ data: null, error: null });
  const loader = useRef(load); loader.current = load;
  useEffect(() => {
    setState({ data: null, error: null });
    if (!key) return;
    let live = true;
    loader.current().then((data) => { if (live) setState({ data, error: null }); }).catch((e) => { if (live) setState({ data: null, error: errorCode(e) }); });
    return () => { live = false; };
  }, [key]);
  return state;
}

export default function DatabaseSectionEditor({ instanceId, config: c, lang, onChange }: { instanceId: string; config: DbSectionConfig; lang: Lang; onChange: (c: DbSectionConfig) => void }) {
  const { t } = useTranslation('mod:report-builder');
  const [instances, setInstances] = useState<DbInstance[] | null>(null);
  const [detected, setDetected] = useState<string[]>([]);
  const [busy, setBusy] = useState<'detect' | 'preview' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Doc | null>(null);
  const drag = useRef<number | null>(null);

  useEffect(() => { api.dbSources(instanceId).then((v) => setInstances(Array.isArray(v) ? v : [])).catch(() => setInstances([])); }, [instanceId]);
  // Un aperçu ne doit jamais rester affiché sous une configuration qui a changé depuis.
  const fingerprint = JSON.stringify(c);
  useEffect(() => { setPreview(null); setError(null); }, [fingerprint]);

  const { source: src, query: q } = c;
  const inst = instances?.find((x) => x.moduleId === src.moduleId && x.instanceId === src.instanceId);
  const mongo = src.moduleId === 'mongodb-manager';
  const visual = VISUAL.includes(q.mode);
  const objectName = mongo ? q.collection : q.name;
  const ref = src.moduleId && src.instanceId ? `${src.moduleId}|${src.instanceId}` : null;
  const schemaOf = (p: { database?: string; schema?: string; name?: string }) => api.dbSchema(instanceId, src.moduleId as DbInstance['moduleId'], src.instanceId, p);
  const dbs = useSchemaLevel(ref, () => schemaOf({}));
  const objects = useSchemaLevel(ref && src.database ? `${ref}|${src.database}` : null, () => schemaOf({ database: src.database }));
  const fields = useSchemaLevel(ref && src.database && visual && objectName ? `${ref}|${src.database}|${q.schema ?? ''}|${objectName}` : null, () => schemaOf({ database: src.database, schema: q.schema, name: objectName }));
  const schemaError = dbs.error ?? objects.error ?? fields.error;

  const set = (patch: Partial<DbSectionConfig>) => onChange({ ...c, ...patch });
  const setQuery = (patch: Partial<DbQuery>) => set({ query: { ...q, ...patch } });
  const blank = { columns: [], groupBy: [], aggregations: [], sortBy: [], summaryOnly: false };
  const reset = (source: DbSectionConfig['source'], mode: DbMode) => { setDetected([]); onChange({ ...c, ...blank, source, query: mode === 'table' ? { mode, whereFilters: [] } : { mode } }); };
  const pickInstance = (value: string) => {
    const next = instances?.find((x) => `${x.moduleId}|${x.instanceId}` === value);
    reset({ moduleId: next?.moduleId ?? '', instanceId: next?.instanceId ?? '', database: '' }, next?.modes[0] ?? 'table');
  };
  const pickObject = (value: string) => {
    const o = objects.data?.objects?.[Number(value)];
    set({ ...blank, query: mongo ? { mode: q.mode, collection: o?.name, ...(q.mode === 'aggregate' ? { aggregationPipeline: q.aggregationPipeline } : {}) } : { mode: q.mode, schema: o?.schema, name: o?.name, whereFilters: [] } });
  };
  const objectIndex = (objects.data?.objects ?? []).findIndex((o) => o.name === objectName && (mongo || (o.schema ?? '') === (q.schema ?? '')));

  const typed = new Map((fields.data?.fields ?? []).map((f) => [f.name, f.type]));
  const known = [...new Set([...typed.keys(), ...detected, ...c.columns.map((x) => x.field)])];
  const available = known.filter((f) => !c.columns.some((x) => x.field === f));

  const addColumn = (field: string) => set({ columns: [...c.columns, { field, label: field, format: formatFor(typed.get(field) ?? '') }] });
  const setColumn = (i: number, patch: Partial<DbColumn>) => set({ columns: c.columns.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const moveColumn = (from: number, to: number) => {
    if (to < 0 || to >= c.columns.length || from === to) return;
    const next = [...c.columns]; const [m] = next.splice(from, 1); next.splice(to, 0, m!); set({ columns: next });
  };
  const setGroup = (i: number, patch: Partial<DbGroup>) => set({ groupBy: c.groupBy.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const setAgg = (i: number, patch: Partial<DbAggregation>) => set({ aggregations: c.aggregations.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const setSort = (i: number, patch: Partial<DbSort>) => set({ sortBy: c.sortBy.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const setFilter = (i: number, patch: Partial<DbFilter>) => setQuery({ whereFilters: (q.whereFilters ?? []).map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const removeAgg = (i: number) => set({
    aggregations: c.aggregations.filter((_, j) => j !== i),
    // les tris de groupes pointent sur un calcul par son rang : on les recale
    groupBy: c.groupBy.map(({ sortByAggregation: s, ...g }) => (!s || s.index === i ? g : { ...g, sortByAggregation: { ...s, index: s.index > i ? s.index - 1 : s.index } })),
  });

  const run = async (kind: 'detect' | 'preview') => {
    setBusy(kind); setError(null);
    try {
      if (kind === 'detect') {
        const found = (await api.dbDetect(instanceId, c)).fields;
        setDetected(found);
        if (!found.length) setError('noColumns');
      } else setPreview(await api.dbPreview(instanceId, c, lang));
    } catch (e) { setError(errorCode(e)); } finally { setBusy(null); }
  };

  const fieldOptions = (current: string) => [...new Set([...known, ...(current && current !== '*' ? [current] : [])])].map((f) => <option key={f} value={f}>{f}</option>);
  const badge = <span className="self-start rounded-md border border-hud-accent px-1.5 py-0.5 text-xs text-hud-accent" data-testid="rb-db-engine">{inst?.engine}</span>;
  const block = preview?.blocks[0];

  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="rb-db-editor">
      <Step n={1} title={t('db.stepSource')}>
        <Field label={t('db.instance')}>
          <select className={inputClass} value={ref ?? ''} onChange={(e) => pickInstance(e.target.value)}>
            <option value="">{t('db.pickInstance')}</option>
            {(instances ?? []).map((x) => <option key={`${x.moduleId}|${x.instanceId}`} value={`${x.moduleId}|${x.instanceId}`}>{x.engine} — {x.name}</option>)}
            {ref && instances && !inst && <option value={ref}>{t('db.instanceMissing')}</option>}
          </select>
        </Field>
        {instances?.length === 0 && <p className="text-xs text-hud-warn">{t('db.noInstances')}</p>}
        {inst && badge}
        {ref && <>
          <Field label={t('db.database')}>
            <select className={inputClass} value={src.database} onChange={(e) => reset({ ...src, database: e.target.value }, q.mode)}>
              <option value="">{t('db.pickDatabase')}</option>
              {[...new Set([...(dbs.data?.databases ?? []), ...(src.database ? [src.database] : [])])].map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </Field>
          {src.database && <>
            <Field label={t('db.mode')}>
              <select className={inputClass} value={q.mode} onChange={(e) => reset(src, e.target.value as DbMode)}>
                {(mongo ? ['find', 'aggregate'] : ['table', 'sql']).map((m) => <option key={m} value={m}>{t(`db.modes.${m}`)}</option>)}
              </select>
            </Field>
            {q.mode !== 'sql' && (
              <Field label={t(mongo ? 'db.collection' : 'db.table')}>
                <select className={inputClass} value={objectIndex < 0 ? '' : String(objectIndex)} onChange={(e) => pickObject(e.target.value)}>
                  <option value="">{objectName || t(mongo ? 'db.pickCollection' : 'db.pickTable')}</option>
                  {(objects.data?.objects ?? []).map((o, i) => <option key={`${o.schema ?? ''}.${o.name}`} value={i}>{o.schema ? `${o.schema}.` : ''}{o.name}{o.kind === 'view' ? ` (${t('db.view')})` : ''}</option>)}
                </select>
              </Field>
            )}
            {q.mode === 'sql' && (
              <Field label={t('db.sql')}>
                <textarea className={`${inputClass} min-h-28 font-mono`} spellCheck={false} maxLength={20000} placeholder="SELECT …" value={q.sql ?? ''} onChange={(e) => setQuery({ sql: e.target.value })} />
              </Field>
            )}
            {q.mode === 'aggregate' && (
              <Field label={t('db.pipeline')}>
                <textarea className={`${inputClass} min-h-28 font-mono`} spellCheck={false} placeholder='[{ "$match": {} }]' value={q.aggregationPipeline ?? ''} onChange={(e) => setQuery({ aggregationPipeline: e.target.value })} />
              </Field>
            )}
            {q.mode === 'find' && objectName && (
              <Field label={t('db.filterJson')}>
                <textarea className={`${inputClass} min-h-16 font-mono`} spellCheck={false} placeholder='{ "statut": "payée" }' value={q.filterJson ?? ''} onChange={(e) => setQuery({ filterJson: e.target.value || undefined })} />
              </Field>
            )}
            {q.mode === 'table' && objectName && <>
              {(q.whereFilters ?? []).map((f, i) => (
                <div key={i} className="grid grid-cols-[1fr_auto_1fr_auto] items-center gap-1">
                  <select className={inputClass} aria-label={t('db.filterField')} value={f.field} onChange={(e) => setFilter(i, { field: e.target.value })}>{fieldOptions(f.field)}</select>
                  <select className={inputClass} aria-label={t('db.filterOp')} value={f.op} onChange={(e) => setFilter(i, { op: e.target.value as DbFilter['op'] })}>{DB_FILTER_OPS.map((o) => <option key={o} value={o}>{t(`db.ops.${o}`)}</option>)}</select>
                  {f.op === 'isNull' || f.op === 'notNull' ? <span /> : <input className={inputClass} aria-label={t('db.filterValue')} value={String(f.value ?? '')} maxLength={1000} onChange={(e) => setFilter(i, { value: e.target.value })} />}
                  <Button onClick={() => setQuery({ whereFilters: (q.whereFilters ?? []).filter((_, j) => j !== i) })} aria-label={t('builder.remove')}>✕</Button>
                </div>
              ))}
              {known.length > 0 && (q.whereFilters ?? []).length < 20 && <div><Button onClick={() => setQuery({ whereFilters: [...(q.whereFilters ?? []), { field: known[0]!, op: 'eq', value: '' }] })}>{t('db.addFilter')}</Button></div>}
            </>}
            {visual && objectName && (
              <Field label={t('db.periodField')}>
                <select className={inputClass} value={q.periodField ?? ''} onChange={(e) => setQuery({ periodField: e.target.value || undefined })}>
                  <option value="">{t('db.noPeriod')}</option>
                  {fieldOptions(q.periodField ?? '')}
                </select>
              </Field>
            )}
            {!visual && <div><Button onClick={() => void run('detect')} disabled={busy !== null || !isQueryComplete(c)}>{busy === 'detect' ? t('db.detecting') : t('db.detect')}</Button></div>}
            <p className="text-xs text-hud-muted">{t('db.readOnlyHint')}</p>
          </>}
        </>}
        {schemaError && <p className="text-xs text-hud-danger" role="alert">{t(`db.errors.${schemaError}`, { defaultValue: t('db.errors.error') })}</p>}
      </Step>

      {known.length > 0 && (
        <Step n={2} title={t('db.stepColumns')}>
          <ol className="flex flex-col gap-1" data-testid="rb-db-columns">
            {c.columns.map((col, i) => (
              <li key={col.field} onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => { if (drag.current === null) return; e.stopPropagation(); moveColumn(drag.current, i); drag.current = null; }}
                className="flex flex-col gap-1 rounded-md border border-hud-accent p-1.5">
                <div className="flex cursor-grab items-center gap-1 active:cursor-grabbing" draggable onDragStart={(e) => { e.stopPropagation(); drag.current = i; }} onDragEnd={() => { drag.current = null; }}>
                  {/* Pas de <label> englobant : un clic sur l'en-tête (la poignée) retirerait la colonne. */}
                  <div className="flex min-w-0 flex-1 items-center gap-2 text-xs text-hud-primary">
                    <input type="checkbox" checked aria-label={col.field} onChange={() => set({ columns: c.columns.filter((_, j) => j !== i) })} />
                    <span className="truncate">{col.field}</span>
                  </div>
                  <Button onClick={() => moveColumn(i, i - 1)} disabled={i === 0} aria-label={`${t('builder.moveUp')} : ${col.field}`}>↑</Button>
                  <Button onClick={() => moveColumn(i, i + 1)} disabled={i === c.columns.length - 1} aria-label={`${t('builder.moveDown')} : ${col.field}`}>↓</Button>
                </div>
                <div className="grid grid-cols-2 gap-1">
                  <input className={inputClass} aria-label={`${t('db.columnLabel')} : ${col.field}`} placeholder={t('db.columnLabel')} value={col.label} maxLength={120} onChange={(e) => setColumn(i, { label: e.target.value })} />
                  <select className={inputClass} aria-label={`${t('db.columnFormat')} : ${col.field}`} value={col.format} onChange={(e) => setColumn(i, { format: e.target.value as DbColumn['format'], align: undefined })}>{DB_FORMATS.map((f) => <option key={f} value={f}>{t(`db.formats.${f}`)}</option>)}</select>
                  <select className={inputClass} aria-label={`${t('db.columnAlign')} : ${col.field}`} value={col.align ?? ''} onChange={(e) => setColumn(i, { align: (e.target.value || undefined) as DbColumn['align'] })}>
                    <option value="">{t('db.aligns.auto')}</option>
                    {(['left', 'center', 'right'] as const).map((a) => <option key={a} value={a}>{t(`db.aligns.${a}`)}</option>)}
                  </select>
                  <input type="number" className={inputClass} aria-label={`${t('db.columnWidth')} : ${col.field}`} title={t('db.columnWidth')} min={0.5} max={10} step={0.5} value={col.width ?? 1} onChange={(e) => setColumn(i, { width: Math.min(10, Math.max(0.5, Number(e.target.value) || 1)) })} />
                  {col.format === 'currency' && <input className={inputClass} aria-label={`${t('db.currency')} : ${col.field}`} placeholder="CAD" value={col.currency ?? 'CAD'} maxLength={3} onChange={(e) => setColumn(i, { currency: e.target.value.toUpperCase() })} />}
                </div>
              </li>
            ))}
            {available.map((f) => (
              <li key={f} className="px-1.5">
                <label className="flex items-center gap-2 text-xs text-hud-muted">
                  <input type="checkbox" checked={false} disabled={c.columns.length >= 40} onChange={() => addColumn(f)} />
                  <span className="truncate">{f}</span>
                  {typed.get(f) && <span className="truncate opacity-70">{typed.get(f)}</span>}
                </label>
              </li>
            ))}
          </ol>
        </Step>
      )}

      {c.columns.length > 0 && (
        <Step n={3} title={t('db.stepGroups')}>
          {c.groupBy.map((g, i) => (
            <div key={i} className="flex flex-col gap-1 rounded-md border border-hud-border p-1.5">
              <div className="flex items-center gap-1">
                <span className="shrink-0 text-xs text-hud-muted">{t('db.level', { n: i + 1 })}</span>
                <select className={inputClass} aria-label={t('db.groupField', { n: i + 1 })} value={g.field} onChange={(e) => setGroup(i, { field: e.target.value })}>{fieldOptions(g.field)}</select>
                <Button onClick={() => set({ groupBy: c.groupBy.filter((_, j) => j !== i), ...(c.groupBy.length === 1 ? { summaryOnly: false } : {}) })} aria-label={t('builder.remove')}>✕</Button>
              </div>
              <div className="grid grid-cols-2 gap-1">
                <input className={inputClass} aria-label={t('db.groupLabel', { n: i + 1 })} placeholder={t('db.columnLabel')} value={g.label} maxLength={120} onChange={(e) => setGroup(i, { label: e.target.value })} />
                <select className={inputClass} aria-label={t('db.groupSort', { n: i + 1 })}
                  value={g.sortByAggregation ? `agg:${g.sortByAggregation.index}:${g.sortByAggregation.direction}` : `key:${g.sortDirection ?? 'asc'}`}
                  onChange={(e) => { const [kind, a, b] = e.target.value.split(':'); setGroup(i, kind === 'agg' ? { sortByAggregation: { index: Number(a), direction: b as 'asc' | 'desc' } } : { sortByAggregation: undefined, sortDirection: a as 'asc' | 'desc' }); }}>
                  <option value="key:asc">{t('db.groupSortKey.asc')}</option>
                  <option value="key:desc">{t('db.groupSortKey.desc')}</option>
                  {c.aggregations.flatMap((a, k) => (['desc', 'asc'] as const).map((d) => (
                    <option key={`${k}${d}`} value={`agg:${k}:${d}`}>{t(`db.groupSortAgg.${d}`, { label: a.label || `${t(`db.operations.${a.operation}`)} ${a.field}` })}</option>
                  )))}
                </select>
              </div>
              <label className="flex items-center gap-2 text-xs text-hud-muted"><input type="checkbox" checked={!!g.pageBreakBetweenGroups} onChange={(e) => setGroup(i, { pageBreakBetweenGroups: e.target.checked })} />{t('db.pageBreak')}</label>
            </div>
          ))}
          {c.groupBy.length < 3 && known.some((f) => !c.groupBy.some((g) => g.field === f)) && <div><Button onClick={() => { const f = known.find((x) => !c.groupBy.some((g) => g.field === x))!; set({ groupBy: [...c.groupBy, { field: f, label: c.columns.find((x) => x.field === f)?.label ?? f }] }); }}>{t('db.addGroup')}</Button></div>}
          {c.groupBy.length > 0 && <label className="flex items-center gap-2 text-xs text-hud-muted"><input type="checkbox" checked={c.summaryOnly} onChange={(e) => set({ summaryOnly: e.target.checked })} />{t('db.summaryOnly')}</label>}

          {c.aggregations.map((a, i) => (
            <div key={i} className="grid grid-cols-[1fr_1fr_1fr_auto] items-center gap-1">
              <select className={inputClass} aria-label={t('db.aggOperation')} value={a.operation} onChange={(e) => { const operation = e.target.value as DbAggregation['operation']; setAgg(i, { operation, ...(operation !== 'count' && a.field === '*' ? { field: known[0]! } : {}) }); }}>{DB_OPERATIONS.map((o) => <option key={o} value={o}>{t(`db.operations.${o}`)}</option>)}</select>
              <select className={inputClass} aria-label={t('db.aggField')} value={a.field} onChange={(e) => setAgg(i, { field: e.target.value })}>
                {a.operation === 'count' && <option value="*">{t('db.allRows')}</option>}
                {fieldOptions(a.field)}
              </select>
              <input className={inputClass} aria-label={t('db.aggLabel')} placeholder={t('db.columnLabel')} value={a.label} maxLength={120} onChange={(e) => setAgg(i, { label: e.target.value })} />
              <Button onClick={() => removeAgg(i)} aria-label={t('builder.remove')}>✕</Button>
            </div>
          ))}
          {c.aggregations.length < 10 && <div><Button onClick={() => { const num = c.columns.find((x) => x.format === 'currency' || x.format === 'number'); set({ aggregations: [...c.aggregations, num ? { field: num.field, operation: 'sum', label: '' } : { field: '*', operation: 'count', label: '' }] }); }}>{t('db.addAggregation')}</Button></div>}

          {c.sortBy.map((s, i) => (
            <div key={i} className="grid grid-cols-[1fr_1fr_auto] items-center gap-1">
              <select className={inputClass} aria-label={t('db.sortField')} value={s.field} onChange={(e) => setSort(i, { field: e.target.value })}>{fieldOptions(s.field)}</select>
              <select className={inputClass} aria-label={t('db.sortDirection')} value={s.direction} onChange={(e) => setSort(i, { direction: e.target.value as DbSort['direction'] })}>
                <option value="asc">{t('db.asc')}</option><option value="desc">{t('db.desc')}</option>
              </select>
              <Button onClick={() => set({ sortBy: c.sortBy.filter((_, j) => j !== i) })} aria-label={t('builder.remove')}>✕</Button>
            </div>
          ))}
          {c.sortBy.length < 5 && <div><Button onClick={() => set({ sortBy: [...c.sortBy, { field: c.columns[0]!.field, direction: 'asc' }] })}>{t('db.addSort')}</Button></div>}

          <Field label={t('db.maxRows')}><input type="number" className={inputClass} min={1} max={10000} value={c.maxRows} onChange={(e) => set({ maxRows: Math.min(10000, Math.max(1, Math.trunc(Number(e.target.value)) || 1)) })} /></Field>
        </Step>
      )}

      {c.columns.length > 0 && (
        <div className="flex min-w-0 flex-col gap-2">
          <div><Button variant="primary" onClick={() => void run('preview')} disabled={busy !== null || !isDatabaseConfigComplete(c)}>{busy === 'preview' ? t('db.previewing') : t('db.preview')}</Button></div>
          {block?.kind === 'data-table' && (
            <div className="rb-paper max-h-96 overflow-auto" data-testid="rb-db-preview"><DataTable b={block} noData={preview!.meta.t.noData} /></div>
          )}
        </div>
      )}
      {error && <p className="text-xs text-hud-danger" role="alert">{t(`db.errors.${error}`, { defaultValue: t('db.errors.error') })}</p>}
    </div>
  );
}
