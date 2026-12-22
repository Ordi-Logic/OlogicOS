import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, HudPanel } from '@ologicos/sdk';
import { base, dateText, errText, fmtBytes, fmtNum, fmtPct, fragClass, post, useAction, type Maintenance as Data, type TableRow } from '../useMysql';

const key = (r: { database: string; table: string }) => `${r.database}.${r.table}`;
type Action = 'analyze' | 'optimize';

function Table({ rows, canAct, isAdmin, busy, onRun, done, testId }: { rows: TableRow[]; canAct: boolean; isAdmin: boolean; busy: boolean; onRun: (r: TableRow, a: Action) => void; done: string | null; testId: string }) {
  const { t } = useTranslation('mod:mysql-manager');
  const [confirm, setConfirm] = useState<{ k: string; action: Action } | null>(null);
  return (
    <div className="overflow-auto">
      <table className="w-full text-sm" data-testid={testId}>
        <thead><tr className="text-left text-hud-muted">
          <th className="px-3 py-1.5">{t('health.table')}</th><th>{t('health.engine')}</th><th>{t('health.rows')}</th><th>{t('health.size')}</th><th>{t('health.free')}</th><th>{t('health.fragmentation')}</th><th />
        </tr></thead>
        <tbody>
          {rows.map((r) => {
            const k = key(r);
            const mine = confirm?.k === k ? confirm.action : null;
            return (
              <tr key={k} className="border-t border-hud-border/50" data-testid="my-health-row">
                <td className="px-3 py-1.5"><span className="text-hud-muted">{r.database}.</span>{r.table}</td>
                <td className="text-xs text-hud-muted">{r.engine ?? '—'}</td>
                <td className="tabular-nums">{fmtNum(r.rows)}</td>
                <td className="tabular-nums">{fmtBytes(r.dataBytes + r.indexBytes, t)}</td>
                <td className="tabular-nums">{fmtBytes(r.freeBytes, t)}</td>
                <td className={`tabular-nums ${fragClass(r.fragPct)}`}>{fmtPct(r.fragPct)}</td>
                <td className="space-x-1 pr-3 text-right">
                  {done === k && <span className="text-xs text-hud-ok" role="status">{t('health.done')}</span>}
                  {mine ? (
                    <>
                      <Button type="button" variant="danger" disabled={busy} onClick={() => { setConfirm(null); onRun(r, mine); }} data-testid="my-health-confirm">{t(`health.confirm.${mine}`)}</Button>
                      <Button type="button" onClick={() => setConfirm(null)}>{t('cancel')}</Button>
                    </>
                  ) : (
                    <>
                      <Button type="button" disabled={!canAct || busy} onClick={() => setConfirm({ k, action: 'analyze' })} data-testid="my-analyze">{t('health.analyze')}</Button>
                      <Button type="button" disabled={!isAdmin || busy} title={isAdmin ? undefined : t('health.adminOnly')} onClick={() => setConfirm({ k, action: 'optimize' })} data-testid="my-optimize">{t('health.optimize')}</Button>
                    </>)}
                </td>
              </tr>);
          })}
          {rows.length === 0 && <tr><td colSpan={7} className="px-3 py-2 text-hud-muted">{t('health.none')}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

/** `cached` : agrégat de la dernière collecte ; « Actualiser » interroge l'instance en direct (statistiques fraîches). */
export default function Health({ instanceId, cached, canAct, isAdmin }: { instanceId: string; cached: Data | null; canAct: boolean; isAdmin: boolean }) {
  const { t, i18n } = useTranslation('mod:mysql-manager');
  const [live, setLive] = useState<Data | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [loadErr, setLoadErr] = useState(false);
  const { run, busy, error } = useAction();
  const data = live ?? cached;

  const reload = useCallback(async () => {
    try { setLive(await apiFetch<Data>(`${base(instanceId)}/maintenance`)); setLoadErr(false); } catch { setLoadErr(true); }
  }, [instanceId]);

  const exec = (r: TableRow, action: Action) => {
    setDone(null);
    void run(() => post(`${base(instanceId)}/maintenance/${action}`, { database: r.database, table: r.table })).then((x) => { if (x) { setDone(key(r)); void reload(); } });
  };

  return (
    <div className="flex flex-col gap-3" data-testid="my-health">
      <div className="flex flex-wrap items-center gap-3 text-xs text-hud-muted">
        <span>{live ? t('health.live') : data?.at ? t('health.cachedAt', { time: dateText(data.at, i18n.language) }) : t('health.noData')}</span>
        <Button type="button" onClick={() => void reload()} data-testid="my-health-reload">{t('health.reload')}</Button>
        {!canAct && <span className="text-hud-warn">{t('health.readOnlyHint')}</span>}
      </div>
      <p className="text-xs text-hud-muted">{t('health.hint')}</p>
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      {loadErr && <p role="alert" className="text-sm text-hud-danger">{t('loadError')}</p>}
      <HudPanel title={t('health.topFragmented')}><Table rows={data?.topFragmented ?? []} canAct={canAct} isAdmin={isAdmin} busy={busy} onRun={exec} done={done} testId="my-top-fragmented" /></HudPanel>
      <HudPanel title={t('health.topSize')}><Table rows={data?.topSize ?? []} canAct={canAct} isAdmin={isAdmin} busy={busy} onRun={exec} done={done} testId="my-top-size" /></HudPanel>
    </div>
  );
}
