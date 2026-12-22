import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { inputClass } from '@ologicos/sdk';
import { fetchDbSchema, fetchDbSources } from './api';
import type { DbInstance, DbModuleId, DbQuery, DbSchema, DbSpec, SeriesDef } from './types';

const label = 'flex flex-col gap-0.5 text-xs text-hud-muted';
const selCls = `${inputClass} py-1`;
const isJson = (text: string | undefined, array: boolean) => {
  try { const v: unknown = JSON.parse(text ?? ''); return array ? Array.isArray(v) : !!v && typeof v === 'object' && !Array.isArray(v); } catch { return false; }
};

/** Une série est « prête » quand sa source est assez renseignée pour être interrogée (le serveur revalide tout). */
export function isDbSeriesReady(s: SeriesDef): boolean {
  const d = s.db; const q = d?.query;
  if (!d || !q || !s.moduleId || !s.instanceId || !d.database || !d.timeField) return false;
  switch (q.mode) {
    case 'table': return !!q.name && (s.moduleId === 'mysql-manager' || !!q.schema);
    case 'sql': return /^\s*(\(|select\b|with\b)/i.test(q.sql ?? '');
    case 'find': return !!q.collection && isJson(q.filterJson || '{}', false);
    case 'aggregate': return !!q.collection && isJson(q.aggregationPipeline, true);
    default: return false;
  }
}
export const emptyDb = (): DbSpec => ({ database: '', query: { mode: 'table' }, timeField: '' });

function useSchema(key: string | null, load: () => Promise<DbSchema>) {
  const [state, setState] = useState<{ data: DbSchema | null; error: boolean }>({ data: null, error: false });
  useEffect(() => {
    if (!key) { setState({ data: null, error: false }); return undefined; }
    let off = false;
    load().then((data) => { if (!off) setState({ data, error: false }); }).catch(() => { if (!off) setState({ data: null, error: true }); });
    return () => { off = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state;
}

/** Source « base de données » d'une série : instance → base → table (ou requête) → champ temps → champ valeur. */
export function DbSeriesFields({ s, onChange }: { s: SeriesDef; onChange: (p: Partial<SeriesDef>) => void }) {
  const { t } = useTranslation('mod:custom-charts');
  const [sources, setSources] = useState<DbInstance[] | null>(null);
  useEffect(() => { void fetchDbSources().then(setSources).catch(() => setSources([])); }, []);
  const db = s.db ?? emptyDb();
  const q = db.query;
  const mongo = s.moduleId === 'mongodb-manager';
  const ref = s.moduleId && s.instanceId ? `${s.moduleId}|${s.instanceId}` : null;
  const load = (p: { database?: string; schema?: string; name?: string }) => fetchDbSchema(s.moduleId as DbModuleId, s.instanceId, p);
  const dbs = useSchema(ref, () => load({}));
  const objects = useSchema(ref && db.database ? `${ref}|${db.database}` : null, () => load({ database: db.database }));
  const objectName = mongo ? q.collection : q.name;
  const fields = useSchema(ref && db.database && objectName && (q.mode === 'table' || q.mode === 'find') ? `${ref}|${db.database}|${q.schema ?? ''}|${objectName}` : null, () => load({ database: db.database, schema: q.schema, name: objectName }));
  const setDb = (p: Partial<DbSpec>) => onChange({ db: { ...db, ...p } });
  const setQuery = (p: Partial<DbQuery>) => setDb({ query: { ...q, ...p } });
  const fieldNames = (fields.data?.fields ?? []).map((f) => f.name);
  const err = dbs.error || objects.error || fields.error;
  const objIdx = (objects.data?.objects ?? []).findIndex((o) => o.name === objectName && (mongo || (o.schema ?? '') === (q.schema ?? '')));

  const fieldInput = (value: string, set: (v: string) => void, text: string, optional = false) => (
    <label className={label}>{text}
      {fieldNames.length ? (
        <select className={selCls} value={value} onChange={(e) => set(e.target.value)}><option value="">{optional ? t('db.count') : '—'}</option>{fieldNames.map((f) => <option key={f} value={f}>{f}</option>)}</select>
      ) : <input className={selCls} value={value} maxLength={255} placeholder={optional ? t('db.count') : ''} onChange={(e) => set(e.target.value)} />}
    </label>
  );

  return (
    <div className="flex flex-col gap-1.5" data-testid="db-series">
      <div className="grid grid-cols-2 gap-1.5">
        <label className={label}>{t('db.instance')}
          <select className={selCls} value={ref ? `${s.moduleId}|${s.instanceId}` : ''} onChange={(e) => {
            const [moduleId = '', instanceId = ''] = e.target.value.split('|');
            onChange({ moduleId, instanceId, db: { ...emptyDb(), query: { mode: moduleId === 'mongodb-manager' ? 'find' : 'table' } } });
          }}>
            <option value="">—</option>
            {(sources ?? []).map((i) => <option key={`${i.moduleId}|${i.instanceId}`} value={`${i.moduleId}|${i.instanceId}`}>{i.engine} — {i.name}</option>)}
          </select>
        </label>
        <label className={label}>{t('db.database')}
          <select className={selCls} value={db.database} disabled={!ref} onChange={(e) => setDb({ database: e.target.value, query: { mode: q.mode }, timeField: '', valueField: undefined })}>
            <option value="">—</option>
            {[...new Set([...(dbs.data?.databases ?? []), ...(db.database ? [db.database] : [])])].map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
        </label>
      </div>
      {db.database && (
        <>
          <label className={label}>{t('db.mode')}
            <select className={selCls} value={q.mode} onChange={(e) => setDb({ query: { mode: e.target.value as DbQuery['mode'] }, timeField: '', valueField: undefined })}>
              {(mongo ? ['find', 'aggregate'] : ['table', 'sql']).map((m) => <option key={m} value={m}>{t(`db.modes.${m}`)}</option>)}
            </select>
          </label>
          {q.mode !== 'sql' && (
            <label className={label}>{t(mongo ? 'db.collection' : 'db.table')}
              <select className={selCls} value={objIdx < 0 ? '' : String(objIdx)} onChange={(e) => {
                const o = (objects.data?.objects ?? [])[Number(e.target.value)];
                setDb({ query: mongo ? { ...q, collection: o?.name } : { mode: 'table', schema: o?.schema, name: o?.name }, timeField: '', valueField: undefined });
              }}>
                <option value="">{objectName ?? '—'}</option>
                {(objects.data?.objects ?? []).map((o, i) => <option key={`${o.schema ?? ''}.${o.name}`} value={i}>{o.schema ? `${o.schema}.` : ''}{o.name}</option>)}
              </select>
            </label>
          )}
          {q.mode === 'sql' && (
            <label className={label}>{t('db.sql')}
              <textarea className={`${inputClass} min-h-20 font-mono`} spellCheck={false} maxLength={20000} placeholder="SELECT ts, value FROM …" value={q.sql ?? ''} onChange={(e) => setQuery({ sql: e.target.value })} />
              <span>{t('db.sqlHint')}</span>
            </label>
          )}
          {q.mode === 'aggregate' && (
            <label className={label}>{t('db.pipeline')}
              <textarea className={`${inputClass} min-h-20 font-mono`} spellCheck={false} placeholder='[{ "$match": {} }]' value={q.aggregationPipeline ?? ''} onChange={(e) => setQuery({ aggregationPipeline: e.target.value })} />
            </label>
          )}
          {q.mode === 'find' && q.collection && (
            <label className={label}>{t('db.filterJson')}
              <textarea className={`${inputClass} min-h-12 font-mono`} spellCheck={false} placeholder='{ "status": "ok" }' value={q.filterJson ?? ''} onChange={(e) => setQuery({ filterJson: e.target.value || undefined })} />
            </label>
          )}
          <div className="grid grid-cols-2 gap-1.5">
            {fieldInput(db.timeField, (v) => setDb({ timeField: v }), t('db.timeField'))}
            {fieldInput(db.valueField ?? '', (v) => setDb({ valueField: v || undefined }), t('db.valueField'), true)}
          </div>
        </>
      )}
      {err && <p className="text-xs text-hud-danger" role="alert">{t('db.error')}</p>}
    </div>
  );
}
