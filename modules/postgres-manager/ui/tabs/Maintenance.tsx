import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, HudPanel } from '@ologicos/sdk';
import { base, dateText, enc, errText, fmtBytes, fmtNum, fmtPct, post, useAction, type Maintenance as Data, type TableRow } from '../usePostgres';

const key = (r: { database: string; schema: string; table: string }) => `${r.database}.${r.schema}.${r.table}`;

function Table({ rows, canAct, busy, onVacuum, done, testId }: { rows: TableRow[]; canAct: boolean; busy: boolean; onVacuum: (r: TableRow) => void; done: string | null; testId: string }) {
  const { t, i18n } = useTranslation('mod:postgres-manager');
  const [confirm, setConfirm] = useState<string | null>(null);
  return (
    <div className="overflow-auto">
      <table className="w-full text-sm" data-testid={testId}>
        <thead><tr className="text-left text-hud-muted">
          <th className="px-3 py-1.5">{t('maint.table')}</th><th>{t('maint.size')}</th><th>{t('maint.live')}</th><th>{t('maint.dead')}</th><th>{t('maint.bloat')}</th><th>{t('maint.lastVacuum')}</th><th />
        </tr></thead>
        <tbody>
          {rows.map((r) => {
            const k = key(r);
            const last = r.lastAutovacuum && (!r.lastVacuum || r.lastAutovacuum > r.lastVacuum) ? r.lastAutovacuum : r.lastVacuum;
            return (
              <tr key={k} className="border-t border-hud-border/50" data-testid="pg-maint-row">
                <td className="px-3 py-1.5"><span className="text-hud-muted">{r.database}.{r.schema}.</span>{r.table}</td>
                <td className="tabular-nums">{fmtBytes(r.totalBytes, t)}</td><td className="tabular-nums">{fmtNum(r.live)}</td>
                <td className={`tabular-nums ${r.dead > 0 && r.bloatPct >= 20 ? 'text-hud-warn' : ''}`}>{fmtNum(r.dead)}</td>
                <td className={`tabular-nums ${r.bloatPct >= 50 ? 'text-hud-danger' : r.bloatPct >= 20 ? 'text-hud-warn' : ''}`}>{fmtPct(r.bloatPct)}</td>
                <td className="text-xs text-hud-muted">{dateText(last, i18n.language)}</td>
                <td className="space-x-1 pr-3 text-right">
                  {done === k && <span className="text-xs text-hud-ok" role="status">{t('maint.done')}</span>}
                  {confirm === k ? (
                    <>
                      <Button type="button" variant="danger" disabled={busy} onClick={() => { setConfirm(null); onVacuum(r); }} data-testid="pg-vacuum-confirm">{t('confirm')}</Button>
                      <Button type="button" onClick={() => setConfirm(null)}>{t('cancel')}</Button>
                    </>
                  ) : <Button type="button" disabled={!canAct || busy} onClick={() => setConfirm(k)} data-testid="pg-vacuum">{t('maint.vacuum')}</Button>}
                </td>
              </tr>);
          })}
          {rows.length === 0 && <tr><td colSpan={7} className="px-3 py-2 text-hud-muted">{t('maint.none')}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

/** `cached` : agrégat de la dernière collecte (toutes bases) ; « Actualiser » interroge en direct la base sélectionnée. */
export default function Maintenance({ instanceId, database, cached, canAct }: { instanceId: string; database: string; cached: Data | null; canAct: boolean }) {
  const { t, i18n } = useTranslation('mod:postgres-manager');
  const [live, setLive] = useState<Data | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [loadErr, setLoadErr] = useState(false);
  const { run, busy, error } = useAction();
  const data = live ?? cached;

  useEffect(() => { setLive(null); setDone(null); }, [database, instanceId]);
  const reload = useCallback(async () => {
    try { setLive(await apiFetch<Data>(`${base(instanceId)}/databases/${enc(database)}/maintenance`)); setLoadErr(false); } catch { setLoadErr(true); }
  }, [instanceId, database]);

  const vacuum = (r: TableRow) => {
    setDone(null);
    void run(() => post(`${base(instanceId)}/maintenance/vacuum`, { database: r.database, schema: r.schema, table: r.table })).then((x) => { if (x) { setDone(key(r)); void reload(); } });
  };

  return (
    <div className="flex flex-col gap-3" data-testid="pg-maintenance">
      <div className="flex flex-wrap items-center gap-3 text-xs text-hud-muted">
        <span>{live ? t('maint.liveFor', { db: database }) : data?.at ? t('maint.cachedAt', { time: dateText(data.at, i18n.language) }) : t('maint.noData')}</span>
        <Button type="button" onClick={() => void reload()} data-testid="pg-maint-reload">{t('maint.reload', { db: database })}</Button>
        {!canAct && <span className="text-hud-warn">{t('maint.readOnlyHint')}</span>}
      </div>
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      {loadErr && <p role="alert" className="text-sm text-hud-danger">{t('loadError')}</p>}
      <HudPanel title={t('maint.topDead')}><Table rows={data?.topDead ?? []} canAct={canAct} busy={busy} onVacuum={vacuum} done={done} testId="pg-top-dead" /></HudPanel>
      <HudPanel title={t('maint.topSize')}><Table rows={data?.topSize ?? []} canAct={canAct} busy={busy} onVacuum={vacuum} done={done} testId="pg-top-size" /></HudPanel>
      <HudPanel title={t('maint.unused')}>
        <div className="overflow-auto">
          <table className="w-full text-sm" data-testid="pg-unused">
            <thead><tr className="text-left text-hud-muted"><th className="px-3 py-1.5">{t('maint.index')}</th><th>{t('maint.table')}</th><th>{t('maint.size')}</th></tr></thead>
            <tbody>
              {(data?.unusedIndexes ?? []).map((i) => <tr key={`${key(i)}.${i.index}`} className="border-t border-hud-border/50"><td className="px-3 py-1.5">{i.index}</td><td className="text-hud-muted">{i.database}.{i.schema}.{i.table}</td><td className="tabular-nums">{fmtBytes(i.bytes, t)}</td></tr>)}
              {(data?.unusedIndexes ?? []).length === 0 && <tr><td colSpan={3} className="px-3 py-2 text-hud-muted">{t('maint.none')}</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="px-3 pb-2 text-xs text-hud-muted">{t('maint.unusedHint')}</p>
      </HudPanel>
    </div>
  );
}
