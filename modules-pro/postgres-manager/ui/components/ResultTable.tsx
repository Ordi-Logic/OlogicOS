import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@ologicos/sdk';
import { cell, download, toCsv, type QueryResult } from '../usePostgres';

const PAGE = 50;

/** Résultat paginé côté client (≤ 500 lignes reçues) avec export JSON / CSV. */
export default function ResultTable({ result, name }: { result: QueryResult; name: string }) {
  const { t } = useTranslation('mod:postgres-manager');
  const [page, setPage] = useState(0);
  useEffect(() => setPage(0), [result]);
  const pages = Math.max(1, Math.ceil(result.rows.length / PAGE));
  const rows = result.rows.slice(page * PAGE, (page + 1) * PAGE);
  return (
    <div className="flex flex-col gap-2" data-testid="pg-result">
      <div className="flex flex-wrap items-center gap-3 text-xs text-hud-muted">
        <span data-testid="pg-result-count">{t('sql.rows', { count: result.rows.length })}</span>
        <span>{t('sql.duration', { ms: result.ms })}</span>
        {result.truncated && <span className="text-hud-warn" data-testid="pg-truncated">{t('sql.truncated', { count: result.rows.length })}</span>}
        <span className="ml-auto flex gap-2">
          <Button type="button" onClick={() => download(`${name}.json`, JSON.stringify(result.rows, null, 2), 'application/json')} data-testid="pg-export-json">{t('sql.exportJson')}</Button>
          <Button type="button" onClick={() => download(`${name}.csv`, toCsv(result.columns, result.rows), 'text/csv')} data-testid="pg-export-csv">{t('sql.exportCsv')}</Button>
        </span>
      </div>
      <div className="max-h-96 overflow-auto rounded border border-hud-border">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-hud-surface"><tr className="text-left text-hud-muted">{result.columns.map((c, i) => <th key={`${c}-${i}`} className="px-2 py-1 font-medium">{c}</th>)}</tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={page * PAGE + i} className="border-t border-hud-border/50">
                {result.columns.map((c, j) => <td key={`${c}-${j}`} className="max-w-80 truncate px-2 py-1 font-mono text-xs" title={cell(r[c])}>{r[c] === null || r[c] === undefined ? <span className="text-hud-muted">NULL</span> : cell(r[c])}</td>)}
              </tr>))}
            {result.rows.length === 0 && <tr><td className="px-2 py-2 text-hud-muted" colSpan={Math.max(1, result.columns.length)}>{t('sql.noRows')}</td></tr>}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <div className="flex items-center gap-2 text-xs text-hud-muted">
          <Button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>{t('sql.prev')}</Button>
          <span>{t('sql.page', { page: page + 1, pages })}</span>
          <Button type="button" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>{t('sql.next')}</Button>
        </div>)}
    </div>
  );
}
