import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, HudPanel, inputClass } from '@ologicos/sdk';
import { base, download, errText, post, toCsv, useAction, type Database, type QueryResult } from '../useSqlServer';

const MAX_SHOWN = 1000;
const cell = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

export default function Console({ instanceId, databases, readOnly, isAdmin }: { instanceId: string; databases: Database[]; readOnly: boolean; isAdmin: boolean }) {
  const { t } = useTranslation('mod:sqlserver-manager');
  const choices = databases.filter((d) => d.state === 'ONLINE' && (isAdmin || !d.system));
  const [db, setDb] = useState('');
  const [sql, setSql] = useState('SELECT @@VERSION AS version');
  const [result, setResult] = useState<QueryResult | null>(null);
  const { run, busy, error } = useAction();
  const current = db || choices[0]?.name || '';
  const blocked = !readOnly && !isAdmin;

  const exec = () => {
    if (!sql.trim() || blocked) return;
    void run(() => post<QueryResult>(`${base(instanceId)}/query`, { sql, ...(current ? { database: current } : {}) })).then((r) => { if (r) setResult(r); });
  };

  return (
    <div className="flex flex-col gap-3" data-testid="mssql-console">
      <p className={`text-xs ${readOnly ? 'text-hud-ok' : 'text-hud-warn'}`}>{readOnly ? t('console.readOnlyHint') : isAdmin ? t('console.writeHint') : t('console.writeForbidden')}</p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('console.database')}</span>
          <select className={inputClass} value={current} onChange={(e) => setDb(e.target.value)}>{choices.map((d) => <option key={d.name} value={d.name}>{d.name}</option>)}</select>
        </label>
        <Button variant="primary" disabled={busy || blocked || !sql.trim()} onClick={exec} data-testid="mssql-run">{busy ? t('console.running') : t('console.run')}</Button>
        {result && <>
          <Button onClick={() => download('result.csv', toCsv(result.columns, result.rows), 'text/csv;charset=utf-8')} data-testid="mssql-export-csv">{t('console.exportCsv')}</Button>
          <Button onClick={() => download('result.json', JSON.stringify(result.rows, null, 2), 'application/json')} data-testid="mssql-export-json">{t('console.exportJson')}</Button>
        </>}
      </div>
      <textarea className={`${inputClass} h-40 font-mono text-xs`} spellCheck={false} value={sql} onChange={(e) => setSql(e.target.value)} aria-label={t('console.editor')} data-testid="mssql-sql-input"
        onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') exec(); }} />
      {error && <p role="alert" className="text-sm text-hud-danger" data-testid="mssql-console-error">{errText(t, error)}</p>}
      {result && (
        <HudPanel title={t('console.rows', { count: result.rows.length, ms: result.ms })}>
          {result.truncated && <p className="mb-2 text-xs text-hud-warn">{t('console.truncated', { max: MAX_SHOWN })}</p>}
          <table className="w-full text-xs" data-testid="mssql-grid">
            <thead><tr className="text-left text-hud-muted">{result.columns.map((c) => <th key={c} className="px-2 py-1">{c}</th>)}</tr></thead>
            <tbody>
              {result.rows.map((r, i) => <tr key={i} className="border-t border-hud-border/50">{result.columns.map((c) => <td key={c} className="max-w-96 truncate px-2 py-1" title={cell(r[c])}>{cell(r[c])}</td>)}</tr>)}
              {result.rows.length === 0 && <tr><td colSpan={Math.max(1, result.columns.length)} className="px-2 py-2 text-hud-muted">{t('console.noRows')}</td></tr>}
            </tbody>
          </table>
        </HudPanel>)}
    </div>
  );
}
