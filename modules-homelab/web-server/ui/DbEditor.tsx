// Choix d'une base (instances PostgreSQL / MySQL / SQL Server / MongoDB d'OlogicOS) et liste blanche des tables et colonnes exposées.
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass } from '@ologicos/sdk';
import { base } from './api';
import type { DbDef, TableDef } from './data-types';

interface DbInfo { id: string; name: string; engine: string; module: string; host: string | null }
const IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

export function DbEditor({ value, onChange, withAlias = false, testid }: { value: DbDef; onChange: (v: DbDef) => void; withAlias?: boolean; testid: string }) {
  const { t } = useTranslation('mod:web-server');
  const [dbs, setDbs] = useState<DbInfo[] | null>(null);
  const [found, setFound] = useState<TableDef[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [manual, setManual] = useState({ name: '', columns: '' });

  useEffect(() => { apiFetch<{ databases: DbInfo[] }>(`${base}/databases`).then((r) => setDbs(r.databases)).catch(() => setDbs([])); }, []);

  const set = (patch: Partial<DbDef>) => onChange({ ...value, ...patch });
  const known = useMemo(() => {
    const m = new Map<string, TableDef>();
    for (const f of found) m.set(f.name, f);
    for (const a of value.tables) m.set(a.name, { name: a.name, columns: [...new Set([...(m.get(a.name)?.columns ?? []), ...a.columns])] });
    return [...m.values()].sort((x, y) => x.name.localeCompare(y.name));
  }, [found, value.tables]);
  const allowed = (n: string) => value.tables.find((x) => x.name === n);
  const defaultKey = (cols: string[]) => cols.find((c) => c === 'id' || c === '_id');

  const discover = async () => {
    setBusy(true); setErr(null);
    try { const r = await apiFetch<{ tables: TableDef[] }>(`${base}/databases/introspect`, { method: 'POST', json: { dbInstanceId: value.dbInstanceId, ...(value.database ? { database: value.database } : {}) } }); setFound(r.tables); }
    catch (e) { setErr(e instanceof ApiError ? t(`errors.${e.message}`, { defaultValue: e.message }) : t('errors.FAILED')); }
    setBusy(false);
  };
  const toggleTable = (tb: TableDef) => {
    if (allowed(tb.name)) set({ tables: value.tables.filter((x) => x.name !== tb.name) });
    else set({ tables: [...value.tables, { name: tb.name, columns: [...tb.columns], key: defaultKey(tb.columns) }] });
  };
  const patchTable = (name: string, patch: Partial<TableDef>) => set({ tables: value.tables.map((x) => (x.name === name ? { ...x, ...patch } : x)) });
  const toggleCol = (tb: TableDef, col: string) => {
    const a = allowed(tb.name); if (!a) return;
    const columns = a.columns.includes(col) ? a.columns.filter((c) => c !== col) : [...a.columns, col];
    patchTable(tb.name, { columns, key: a.key && columns.includes(a.key) ? a.key : undefined });
  };
  const addManual = () => {
    const cols = manual.columns.split(',').map((c) => c.trim()).filter(Boolean);
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}(\.[A-Za-z_][A-Za-z0-9_]{0,63})?$/.test(manual.name) || !cols.length || cols.some((c) => !IDENT.test(c))) { setErr(t('settings.data.manualInvalid')); return; }
    setErr(null);
    set({ tables: [...value.tables.filter((x) => x.name !== manual.name), { name: manual.name, columns: cols, key: defaultKey(cols) }] });
    setManual({ name: '', columns: '' });
  };

  return (
    <div className="flex flex-col gap-2 rounded-md border border-hud-border p-2" data-testid={testid}>
      {withAlias && (
        <label className="flex flex-col gap-1 text-sm">{t('settings.data.alias')}
          <input className={inputClass} value={value.alias ?? ''} maxLength={31} onChange={(e) => set({ alias: e.target.value.replace(/[^A-Za-z0-9_-]/g, '') })} data-testid={`${testid}-alias`} />
        </label>
      )}
      <label className="flex flex-col gap-1 text-sm">{t('settings.data.dbInstance')}
        <select className={inputClass} value={value.dbInstanceId} onChange={(e) => { set({ dbInstanceId: e.target.value, tables: [] }); setFound([]); }} data-testid={`${testid}-instance`}>
          <option value="">{t('settings.data.pickDb')}</option>
          {(dbs ?? []).map((d) => <option key={d.id} value={d.id}>{d.name} ({t(`settings.data.engines.${d.engine}`, { defaultValue: d.engine })})</option>)}
          {value.dbInstanceId && !(dbs ?? []).some((d) => d.id === value.dbInstanceId) && <option value={value.dbInstanceId}>{value.dbInstanceId}</option>}
        </select>
      </label>
      {dbs !== null && !dbs.length && <p className="text-xs text-hud-warn">{t('settings.data.noDb')}</p>}
      <div className="grid grid-cols-3 gap-2">
        <label className="flex flex-col gap-1 text-sm">{t('settings.data.database')}
          <input className={inputClass} value={value.database ?? ''} onChange={(e) => set({ database: e.target.value })} data-testid={`${testid}-database`} />
        </label>
        <label className="flex flex-col gap-1 text-sm">{t('settings.data.maxRows')}
          <input className={inputClass} type="number" min={1} max={1000} value={value.maxRows} onChange={(e) => set({ maxRows: Number(e.target.value) || 100 })} />
        </label>
        <label className="flex flex-col gap-1 text-sm">{t('settings.data.timeoutMs')}
          <input className={inputClass} type="number" min={500} max={5000} value={value.timeoutMs} onChange={(e) => set({ timeoutMs: Number(e.target.value) || 3000 })} />
        </label>
      </div>
      <div className="flex items-center gap-2">
        <Button onClick={() => void discover()} disabled={!value.dbInstanceId || busy}>{t('settings.data.discover')}</Button>
        <span className="text-xs text-hud-muted">{t('settings.data.allowlistHint')}</span>
      </div>
      {err && <p className="text-sm text-hud-danger" role="alert">{err}</p>}
      <div className="flex max-h-72 flex-col gap-1 overflow-y-auto" data-testid={`${testid}-tables`}>
        {known.map((tb) => {
          const a = allowed(tb.name);
          return (
            <div key={tb.name} className="rounded-md border border-hud-border p-1 text-sm">
              <label className="flex items-center gap-2 font-medium"><input type="checkbox" checked={!!a} onChange={() => toggleTable(tb)} />{tb.name}</label>
              {a && (
                <div className="mt-1 flex flex-col gap-1 pl-5">
                  <div className="flex flex-wrap gap-x-3 gap-y-1">{tb.columns.map((c) => <label key={c} className="flex items-center gap-1 text-xs"><input type="checkbox" checked={a.columns.includes(c)} onChange={() => toggleCol(tb, c)} />{c}</label>)}</div>
                  <label className="flex items-center gap-2 text-xs">{t('settings.data.key')}
                    <select className={inputClass} value={a.key ?? ''} onChange={(e) => patchTable(tb.name, { key: e.target.value || undefined })}>
                      <option value="">—</option>{a.columns.map((c) => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </label>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-xs">{t('settings.data.manualTable')}<input className={inputClass} value={manual.name} onChange={(e) => setManual({ ...manual, name: e.target.value })} /></label>
        <label className="flex flex-col gap-1 text-xs">{t('settings.data.manualColumns')}<input className={inputClass} value={manual.columns} onChange={(e) => setManual({ ...manual, columns: e.target.value })} placeholder="id,name,total" /></label>
        <Button onClick={addManual}>{t('settings.data.manualAdd')}</Button>
      </div>
    </div>
  );
}
