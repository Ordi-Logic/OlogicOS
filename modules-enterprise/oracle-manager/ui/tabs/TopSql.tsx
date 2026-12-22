import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, HudPanel } from '@ologicos/sdk';
import { base, errText, fmtNum, useAction, type TopStatement } from '../useOracle';

export default function TopSql({ instanceId }: { instanceId: string }) {
  const { t } = useTranslation('mod:oracle-manager');
  const [rows, setRows] = useState<TopStatement[]>([]);
  const { run, busy, error } = useAction();
  const load = useCallback(() => { void run(async () => { setRows((await apiFetch<{ statements: TopStatement[] }>(`${base(instanceId)}/top-sql?limit=25`)).statements); }); }, [instanceId, run]);
  useEffect(() => { load(); }, [load]);
  return (
    <div className="flex flex-col gap-3" data-testid="ora-topsql">
      <div><Button onClick={load} disabled={busy}>{t('refresh')}</Button></div>
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      <HudPanel title={t('topsql.title')}>
        <table className="w-full text-xs">
          <thead><tr className="text-left text-hud-muted">{['sqlId', 'schema', 'elapsed', 'cpu', 'executions', 'gets', 'reads', 'sql'].map((k) => <th key={k} className="px-2 py-1">{t(`topsql.${k}`)}</th>)}</tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.sqlId} className="border-t border-hud-border/50">
                <td className="px-2 py-1 font-mono">{r.sqlId}</td><td className="px-2 py-1">{r.schema ?? '—'}</td>
                <td className="px-2 py-1 tabular-nums">{r.elapsedSec ?? '—'}</td><td className="px-2 py-1 tabular-nums">{r.cpuSec ?? '—'}</td>
                <td className="px-2 py-1 tabular-nums">{fmtNum(r.executions)}</td><td className="px-2 py-1 tabular-nums">{fmtNum(r.bufferGets)}</td><td className="px-2 py-1 tabular-nums">{fmtNum(r.diskReads)}</td>
                <td className="max-w-96 truncate px-2 py-1 font-mono" title={r.sql ?? ''}>{r.sql ?? ''}</td>
              </tr>))}
            {rows.length === 0 && <tr><td colSpan={8} className="px-2 py-2 text-hud-muted">{t('topsql.empty')}</td></tr>}
          </tbody>
        </table>
      </HudPanel>
    </div>
  );
}
