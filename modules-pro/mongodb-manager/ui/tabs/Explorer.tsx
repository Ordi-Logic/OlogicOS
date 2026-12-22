import { useEffect, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, HudPanel, inputClass } from '@ologicos/sdk';
import ExplainPanel from '../components/ExplainPanel';
import JsonTree from '../components/JsonTree';
import type { Selected } from '../components/CollectionPicker';
import { base, enc, errText, fmtBytes, fmtNum, post, useAction, type Collection, type PlanSummary } from '../useMongo';

type Doc = Record<string, unknown>;
interface Result { documents?: Doc[]; count?: number; truncated?: boolean; explain?: PlanSummary }
const cell = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

const SIDE_KEY = 'ologicos.mongo.sideWidth';
const SIDE_MIN = 140;
const SIDE_MAX = 600;

function Tree({ instanceId, selected, onSelect }: { instanceId: string; selected: Selected | null; onSelect: (s: Selected) => void }) {
  const { t } = useTranslation('mod:mongodb-manager');
  const [dbs, setDbs] = useState<string[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [colls, setColls] = useState<Record<string, Collection[]>>({});
  useEffect(() => {
    let alive = true;
    apiFetch<{ databases: { name: string }[] }>(`${base(instanceId)}/databases`).then((r) => { if (alive) setDbs(r.databases.map((d) => d.name)); }).catch(() => undefined);
    return () => { alive = false; };
  }, [instanceId]);
  const toggle = (name: string) => {
    setOpen(open === name ? null : name);
    if (open !== name && !colls[name]) apiFetch<{ collections: Collection[] }>(`${base(instanceId)}/databases/${enc(name)}/collections`).then((r) => setColls((c) => ({ ...c, [name]: [...r.collections].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true })) }))).catch(() => setColls((c) => ({ ...c, [name]: [] })));
  };
  return (
    <ul className="text-sm" aria-label={t('explorer.databases')} data-testid="mongo-tree">
      {dbs.map((d) => (
        <li key={d}>
          <button type="button" className="w-full py-1 text-left hover:text-hud-primary" aria-expanded={open === d} onClick={() => toggle(d)}>{open === d ? '▾' : '▸'} {d}</button>
          {open === d && (
            <ul className="ml-4">
              {(colls[d] ?? []).map((c) => (
                <li key={c.name}>
                  <button type="button" onClick={() => onSelect({ db: d, coll: c.name })} aria-current={selected?.db === d && selected.coll === c.name}
                    className={`flex w-full justify-between gap-2 py-0.5 text-left hover:text-hud-primary ${selected?.db === d && selected.coll === c.name ? 'text-hud-primary' : ''}`}>
                    <span className="truncate">{c.name}</span><span className="text-xs text-hud-muted tabular-nums">{c.count === null ? fmtBytes(null, t) : fmtNum(c.count)}</span>
                  </button>
                </li>))}
              {colls[d] && colls[d].length === 0 && <li className="text-xs text-hud-muted">{t('explorer.noCollections')}</li>}
            </ul>)}
        </li>))}
    </ul>
  );
}

export default function Explorer({ instanceId, selected, onSelect }: { instanceId: string; selected: Selected | null; onSelect: (s: Selected) => void }) {
  const { t } = useTranslation('mod:mongodb-manager');
  const [sideW, setSideW] = useState(() => { const v = Number(window.localStorage.getItem(SIDE_KEY)); return v >= SIDE_MIN && v <= SIDE_MAX ? v : 224; });
  const setSide = (w: number) => { const v = Math.min(SIDE_MAX, Math.max(SIDE_MIN, Math.round(w))); setSideW(v); window.localStorage.setItem(SIDE_KEY, String(v)); };
  const startResize = (e: ReactPointerEvent) => {
    e.preventDefault();
    const x0 = e.clientX; const w0 = sideW;
    const move = (ev: PointerEvent) => setSide(w0 + ev.clientX - x0);
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  const [mode, setMode] = useState<'find' | 'aggregate'>('find');
  const [filter, setFilter] = useState('{}');
  const [projection, setProjection] = useState('');
  const [sort, setSort] = useState('');
  const [pipeline, setPipeline] = useState('[\n  { "$match": {} }\n]');
  const [limit, setLimit] = useState('20');
  const [view, setView] = useState<'table' | 'tree'>('table');
  const [result, setResult] = useState<Result | null>(null);
  const { run, busy, error } = useAction();
  const ready = !!selected?.coll;

  const exec = (explain: boolean) => {
    if (!selected?.coll) return;
    const body = { database: selected.db, collection: selected.coll, mode, explain, limit: Number(limit) || 20, ...(mode === 'find' ? { filter, ...(projection.trim() ? { projection } : {}), ...(sort.trim() ? { sort } : {}) } : { pipeline }) };
    void run(() => post<Result>(`${base(instanceId)}/query`, body)).then((r) => { if (r) setResult((cur) => (explain ? { ...(cur ?? {}), explain: r.explain } : { ...r, explain: cur?.explain })); });
  };
  const docs = result?.documents ?? [];
  const cols = [...new Set(docs.slice(0, 20).flatMap((d) => Object.keys(d)))].slice(0, 12);

  return (
    <div className="grid min-h-0 gap-3 md:gap-0 md:grid-cols-[var(--mongo-side)_0.75rem_1fr]" style={{ '--mongo-side': `${sideW}px` } as CSSProperties} data-testid="mongo-explorer">
      <HudPanel><div className="max-h-[60vh] overflow-auto p-2"><Tree instanceId={instanceId} selected={selected} onSelect={(s) => { onSelect(s); setResult(null); }} /></div></HudPanel>
      <div role="separator" aria-orientation="vertical" tabIndex={0} aria-label={t('explorer.resize')} aria-valuenow={sideW} aria-valuemin={SIDE_MIN} aria-valuemax={SIDE_MAX} data-testid="mongo-resizer"
        onPointerDown={startResize} onKeyDown={(e) => { if (e.key === 'ArrowLeft') setSide(sideW - 16); if (e.key === 'ArrowRight') setSide(sideW + 16); }}
        className="hidden cursor-col-resize touch-none justify-center md:flex"><span className="h-full w-px bg-hud-border hover:bg-hud-accent" /></div>
      <div className="flex min-w-0 flex-col gap-3">
        {!ready ? <p className="text-sm text-hud-muted">{t('explorer.selectColl')}</p> : (
          <>
            <p className="text-sm"><span className="text-hud-muted">{t('explorer.target')}</span> <span className="text-hud-primary">{selected.db}.{selected.coll}</span></p>
            <div className="flex flex-wrap items-center gap-2">
              <div role="group" aria-label={t('explorer.mode')} className="flex gap-1">
                {(['find', 'aggregate'] as const).map((m) => <Button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)}>{t(`explorer.${m}`)}</Button>)}
              </div>
              <label className="flex items-center gap-1 text-sm"><span className="hud-label">{t('explorer.limit')}</span>
                <input className={`${inputClass} w-20`} type="number" min={1} max={100} value={limit} onChange={(e) => setLimit(e.target.value)} /></label>
            </div>
            {mode === 'find' ? (
              <div className="grid gap-2 md:grid-cols-3">
                <label className="flex flex-col gap-1 text-sm md:col-span-3"><span className="hud-label">{t('explorer.filter')}</span>
                  <textarea className={`${inputClass} font-mono`} rows={3} spellCheck={false} value={filter} onChange={(e) => setFilter(e.target.value)} data-testid="mongo-filter" /></label>
                <label className="flex flex-col gap-1 text-sm md:col-span-2"><span className="hud-label">{t('explorer.projection')}</span>
                  <input className={`${inputClass} font-mono`} spellCheck={false} value={projection} placeholder='{ "name": 1 }' onChange={(e) => setProjection(e.target.value)} /></label>
                <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('explorer.sort')}</span>
                  <input className={`${inputClass} font-mono`} spellCheck={false} value={sort} placeholder='{ "_id": -1 }' onChange={(e) => setSort(e.target.value)} /></label>
              </div>
            ) : (
              <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('explorer.pipeline')}</span>
                <textarea className={`${inputClass} font-mono`} rows={6} spellCheck={false} value={pipeline} onChange={(e) => setPipeline(e.target.value)} data-testid="mongo-pipeline" /></label>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="primary" disabled={busy} onClick={() => exec(false)} data-testid="mongo-run">{t('explorer.run')}</Button>
              <Button type="button" disabled={busy} onClick={() => exec(true)} data-testid="mongo-explain-btn">{t('explorer.explain')}</Button>
              {error && <span role="alert" className="text-sm text-hud-danger">{errText(t, error)}</span>}
            </div>
            {result?.explain && <ExplainPanel plan={result.explain} />}
            {result?.documents && (
              <div className="flex min-w-0 flex-col gap-2" data-testid="mongo-results">
                <div className="flex items-center gap-2 text-xs text-hud-muted">
                  <span>{t('explorer.rows', { count: docs.length })}</span>{result.truncated && <span className="text-hud-warn">{t('explorer.truncated')}</span>}
                  <div role="group" aria-label={t('explorer.view')} className="ml-auto flex gap-1">
                    {(['table', 'tree'] as const).map((v) => <Button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)}>{t(`explorer.${v}`)}</Button>)}
                  </div>
                </div>
                {docs.length === 0 ? <p className="text-sm text-hud-muted">{t('explorer.noResults')}</p> : view === 'tree' ? (
                  <div className="max-h-[50vh] overflow-auto">{docs.map((d, i) => <div key={i} className="border-b border-hud-border/50 py-1"><JsonTree value={d} /></div>)}</div>
                ) : (
                  <div className="max-h-[50vh] overflow-auto">
                    <table className="w-full text-xs">
                      <thead><tr className="text-left text-hud-muted">{cols.map((c) => <th key={c} className="px-2 py-1">{c}</th>)}</tr></thead>
                      <tbody>{docs.map((d, i) => <tr key={i} className="border-t border-hud-border/50">{cols.map((c) => <td key={c} className="max-w-xs truncate px-2 py-1 font-mono" title={cell(d[c])}>{cell(d[c])}</td>)}</tr>)}</tbody>
                    </table>
                  </div>)}
              </div>)}
          </>)}
      </div>
    </div>
  );
}
