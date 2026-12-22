import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, HudPanel, inputClass } from '@ologicos/sdk';
import { base, enc, errText, fmtNum, fragClass, post, useAction, type Database, type FragIndex, type MissingIndex } from '../useSqlServer';

export default function Indexes({ instanceId, databases, canWrite, isAdmin, onChanged }: { instanceId: string; databases: Database[]; canWrite: boolean; isAdmin: boolean; onChanged: () => void }) {
  const { t } = useTranslation('mod:sqlserver-manager');
  const choices = databases.filter((d) => d.state === 'ONLINE' && (isAdmin || !d.system));
  const [db, setDb] = useState('');
  const [view, setView] = useState<'fragmented' | 'missing'>('fragmented');
  const [minPct, setMinPct] = useState('10');
  const [frag, setFrag] = useState<FragIndex[] | null>(null);
  const [missing, setMissing] = useState<MissingIndex[] | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [online, setOnline] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const { run, busy, error } = useAction();
  const current = db || choices[0]?.name || '';
  const url = current ? `${base(instanceId)}/databases/${enc(current)}` : null;
  const target = canWrite && !databases.find((d) => d.name === current)?.system && !databases.find((d) => d.name === current)?.readOnly;

  const analyze = () => {
    if (!url) return;
    setNotice(null); setConfirm(null);
    void run(async () => {
      if (view === 'fragmented') setFrag((await apiFetch<{ indexes: FragIndex[] }>(`${url}/fragmentation?minPct=${Number(minPct) || 0}`)).indexes);
      else setMissing((await apiFetch<{ indexes: MissingIndex[] }>(`${url}/missing-indexes`)).indexes);
    });
  };

  const maintain = (x: FragIndex, action: 'reorganize' | 'rebuild') => {
    if (!url || !target) return;
    const key = `${x.schema}.${x.table}.${x.index}:${action}`;
    if (confirm !== key) { setConfirm(key); return; }
    setConfirm(null);
    void run(() => post<{ ms: number }>(`${url}/indexes/maintenance`, { schema: x.schema, table: x.table, index: x.index, action, ...(action === 'rebuild' && online ? { online: true } : {}) }))
      .then((r) => { if (r) { setNotice(t('indexes.done', { name: x.index, action: t(`indexes.${action}`), ms: r.ms })); analyze(); onChanged(); } });
  };

  return (
    <div className="flex flex-col gap-3" data-testid="mssql-indexes">
      {!canWrite && <p className="text-xs text-hud-warn">{t('indexes.readOnlyHint')}</p>}
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('indexes.database')}</span>
          <select className={inputClass} value={current} onChange={(e) => { setDb(e.target.value); setFrag(null); setMissing(null); }} data-testid="mssql-index-db">
            {choices.map((d) => <option key={d.name} value={d.name}>{d.name}</option>)}
          </select>
        </label>
        <div role="tablist" className="flex gap-1">
          {(['fragmented', 'missing'] as const).map((k) => (
            <button key={k} role="tab" type="button" aria-selected={view === k} className={`px-3 py-1.5 text-sm ${view === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted'}`} onClick={() => setView(k)}>{t(`indexes.view.${k}`)}</button>))}
        </div>
        {view === 'fragmented' && (
          <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('indexes.minPct')}</span>
            <input className={`${inputClass} w-24`} type="number" min={0} max={100} value={minPct} onChange={(e) => setMinPct(e.target.value)} />
          </label>)}
        {view === 'fragmented' && target && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={online} onChange={(e) => setOnline(e.target.checked)} />{t('indexes.online')}</label>}
        <Button disabled={!current || busy} onClick={analyze} data-testid="mssql-analyze">{busy ? t('indexes.analyzing') : t('indexes.analyze')}</Button>
      </div>
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      {notice && <p role="status" className="text-sm text-hud-ok">{notice}</p>}
      {view === 'fragmented' ? (
        <HudPanel>
          <table className="w-full text-sm">
            <thead><tr className="text-left text-hud-muted"><th className="px-3 py-1.5">{t('indexes.index')}</th><th>{t('indexes.table')}</th><th>{t('indexes.type')}</th><th>{t('indexes.pages')}</th><th>{t('indexes.frag')}</th><th /></tr></thead>
            <tbody>
              {(frag ?? []).map((x) => {
                const k = `${x.schema}.${x.table}.${x.index}`;
                return (
                  <tr key={k} className="border-t border-hud-border/50" data-testid="mssql-frag-row">
                    <td className="px-3 py-1.5">{x.index}</td><td>{x.schema}.{x.table}</td><td className="text-xs text-hud-muted">{x.type}</td><td className="tabular-nums">{fmtNum(x.pages)}</td>
                    <td className={`tabular-nums font-medium ${fragClass(x.fragPct)}`} data-testid="mssql-frag-pct">{x.fragPct} %</td>
                    <td className="space-x-1 pr-3 text-right">
                      <Button type="button" disabled={!target || busy} onClick={() => maintain(x, 'reorganize')} data-testid="mssql-reorg">{confirm === `${k}:reorganize` ? t('confirm') : t('indexes.reorganize')}</Button>
                      <Button type="button" variant="danger" disabled={!target || busy} onClick={() => maintain(x, 'rebuild')} data-testid="mssql-rebuild">{confirm === `${k}:rebuild` ? t('confirm') : t('indexes.rebuild')}</Button>
                    </td>
                  </tr>);
              })}
              {frag !== null && frag.length === 0 && <tr><td colSpan={6} className="px-3 py-2 text-hud-muted">{t('indexes.noneFragmented')}</td></tr>}
              {frag === null && <tr><td colSpan={6} className="px-3 py-2 text-hud-muted">{t('indexes.hint')}</td></tr>}
            </tbody>
          </table>
        </HudPanel>
      ) : (
        <HudPanel>
          <table className="w-full text-sm">
            <thead><tr className="text-left text-hud-muted"><th className="px-3 py-1.5">{t('indexes.table')}</th><th>{t('indexes.equality')}</th><th>{t('indexes.inequality')}</th><th>{t('indexes.included')}</th><th>{t('indexes.impact')}</th><th>{t('indexes.usage')}</th></tr></thead>
            <tbody>
              {(missing ?? []).map((m, i) => (
                <tr key={`${m.schema}.${m.table}.${i}`} className="border-t border-hud-border/50" data-testid="mssql-missing-row">
                  <td className="px-3 py-1.5">{m.schema}.{m.table}</td><td className="text-xs">{m.equalityColumns ?? '—'}</td><td className="text-xs">{m.inequalityColumns ?? '—'}</td><td className="text-xs">{m.includedColumns ?? '—'}</td>
                  <td className="tabular-nums">{m.impactPct} %</td><td className="tabular-nums">{fmtNum(m.seeks)} / {fmtNum(m.scans)}</td>
                </tr>))}
              {missing !== null && missing.length === 0 && <tr><td colSpan={6} className="px-3 py-2 text-hud-muted">{t('indexes.noneMissing')}</td></tr>}
              {missing === null && <tr><td colSpan={6} className="px-3 py-2 text-hud-muted">{t('indexes.hint')}</td></tr>}
            </tbody>
          </table>
        </HudPanel>)}
    </div>
  );
}
