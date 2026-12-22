import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, HudPanel, inputClass } from '@ologicos/sdk';
import { base, download, errText, post, toCsv, useAction, type QueryResult } from '../useOracle';

const MAX_SHOWN = 1000;
const cell = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

export default function Console({ instanceId, readOnly, isAdmin }: { instanceId: string; readOnly: boolean; isAdmin: boolean }) {
  const { t } = useTranslation('mod:oracle-manager');
  const [sql, setSql] = useState('SELECT banner FROM v$version');
  const [result, setResult] = useState<QueryResult | null>(null);
  const { run, busy, error } = useAction();
  const blocked = !readOnly && !isAdmin;

  const exec = () => {
    if (!sql.trim() || blocked) return;
    void run(() => post<QueryResult>(`${base(instanceId)}/query`, { sql })).then((r) => { if (r) setResult(r); });
  };

  return (
    <div className="flex flex-col gap-3" data-testid="ora-console">
      <p className={`text-xs ${readOnly ? 'text-hud-ok' : 'text-hud-warn'}`}>{readOnly ? t('console.readOnlyHint') : isAdmin ? t('console.writeHint') : t('console.writeForbidden')}</p>
      <div className="flex flex-wrap items-end gap-3">
        <Button variant="primary" disabled={busy || blocked || !sql.trim()} onClick={exec} data-testid="ora-run">{busy ? t('console.running') : t('console.run')}</Button>
        {result && <>
          <Button onClick={() => download('result.csv', toCsv(result.columns, result.rows), 'text/csv;charset=utf-8')} data-testid="ora-export-csv">{t('console.exportCsv')}</Button>
          <Button onClick={() => download('result.json', JSON.stringify(result.rows, null, 2), 'application/json')} data-testid="ora-export-json">{t('console.exportJson')}</Button>
        </>}
      </div>
      <textarea className={`${inputClass} h-40 font-mono text-xs`} spellCheck={false} value={sql} onChange={(e) => setSql(e.target.value)} aria-label={t('console.editor')} data-testid="ora-sql-input"
        onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') exec(); }} />
      {error && <p role="alert" className="text-sm text-hud-danger" data-testid="ora-console-error">{errText(t, error)}</p>}
      {result && (
        <HudPanel title={t('console.rows', { count: result.rows.length, ms: result.ms })}>
          {result.truncated && <p className="mb-2 text-xs text-hud-warn">{t('console.truncated', { max: MAX_SHOWN })}</p>}
          <table className="w-full text-xs" data-testid="ora-grid">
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
