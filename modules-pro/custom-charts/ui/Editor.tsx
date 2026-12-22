import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, IconButton, inputClass } from '@ologicos/sdk';
import { BoardGrid } from './ChartPanel';
import { fetchCatalog, fetchEvents, fetchTemplates, fetchValue, saveBoard, useQueryData } from './api';
import { DbSeriesFields, emptyDb, isDbSeriesReady } from './DbSource';
import { colorVar } from './charts/colors';
import { fmt } from './charts/scale';
import { COLORS, RANGES, UNITS, emptyChart, emptySeries, type Board, type Catalog, type ChartDef, type ChartType, type Probe, type Range, type SeriesDef, type TemplateInfo } from './types';

const TYPES: ChartType[] = ['line', 'area', 'bar', 'gauge', 'stat-sparkline'];
const label = 'flex flex-col gap-0.5 text-xs text-hud-muted';
const selCls = `${inputClass} py-1`;
const numOrUndef = (v: string) => (v.trim() === '' || !Number.isFinite(Number(v)) ? undefined : Number(v));

function SeriesEditor({ s, catalog, onChange, onRemove, onMove }: { s: SeriesDef; catalog: Catalog | null; onChange: (s: SeriesDef) => void; onRemove: () => void; onMove: (d: -1 | 1) => void }) {
  const { t } = useTranslation('mod:custom-charts');
  const [live, setLive] = useState<number | null>(null);
  const [q, setQ] = useState('');
  const mod = catalog?.modules.find((m) => m.moduleId === s.moduleId);
  const inst = mod?.instances.find((i) => i.id === s.instanceId);
  const metrics = (inst?.metrics ?? []).filter((m) => !q || m.path.toLowerCase().includes(q.toLowerCase()));
  useEffect(() => {
    if (!s.moduleId || !s.instanceId || !s.metricPath) { setLive(null); return undefined; }
    let off = false;
    void fetchValue({ moduleId: s.moduleId, instanceId: s.instanceId, path: s.metricPath, collection: s.collection }).then((v) => { if (!off) setLive(v.value); }).catch(() => { if (!off) setLive(null); });
    return () => { off = true; };
  }, [s.moduleId, s.instanceId, s.metricPath, s.collection]);
  const set = (p: Partial<SeriesDef>) => onChange({ ...s, ...p });
  return (
    <div className="flex flex-col gap-2 rounded-md border border-hud-border p-2" data-testid="series-editor">
      <div className="flex items-center gap-1">
        <span className="inline-block h-3 w-3 rounded-full" style={{ background: colorVar(s.color) }} />
        <input className={`${inputClass} flex-1 py-1`} value={s.label} placeholder={t('series.label')} aria-label={t('series.label')} maxLength={60} onChange={(e) => set({ label: e.target.value })} />
        <IconButton icon="chevronUp" label={t('editor.moveUp')} onClick={() => onMove(-1)} />
        <IconButton icon="chevronDown" label={t('editor.moveDown')} onClick={() => onMove(1)} />
        <IconButton icon="trash" label={t('editor.remove')} onClick={onRemove} />
      </div>
      <div className="flex gap-1" role="group" aria-label={t('series.source')}>
        {(['metric', 'db'] as const).map((k) => (
          <button key={k} type="button" aria-pressed={(k === 'db') === !!s.db} data-testid={`series-source-${k}`}
            onClick={() => ((k === 'db') === !!s.db ? undefined : onChange(k === 'db' ? { ...s, db: emptyDb(), moduleId: '', instanceId: '', metricPath: 'db:query', collection: undefined } : { ...s, db: undefined, moduleId: '', instanceId: '', metricPath: '' }))}
            className={`rounded-md border px-2 py-0.5 text-xs ${(k === 'db') === !!s.db ? 'border-hud-accent bg-hud-accent text-hud-accent-contrast' : 'border-hud-border text-hud-muted'}`}>{t(`series.source_${k}`)}</button>
        ))}
      </div>
      {s.db && <DbSeriesFields s={s} onChange={(p) => set(p)} />}
      {!s.db && <div className="grid grid-cols-3 gap-1.5">
        <label className={label}>{t('series.module')}
          <select className={selCls} value={s.moduleId} onChange={(e) => set({ moduleId: e.target.value, instanceId: '', metricPath: '', collection: undefined })}>
            <option value="">—</option>{catalog?.modules.map((m) => <option key={m.moduleId} value={m.moduleId}>{m.moduleId}</option>)}
          </select>
        </label>
        <label className={label}>{t('series.instance')}
          <select className={selCls} value={s.instanceId} disabled={!mod} onChange={(e) => set({ instanceId: e.target.value, metricPath: '', collection: undefined })}>
            <option value="">—</option>{mod?.instances.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
          </select>
        </label>
        <label className={label}>{t('series.metric')}
          <select className={selCls} value={s.metricPath} disabled={!inst} onChange={(e) => {
            const m = inst?.metrics.find((x) => x.path === e.target.value);
            set({ metricPath: e.target.value, collection: m?.collection, unit: s.unit || m?.unitHint || '', label: s.label || m?.label || e.target.value });
          }}>
            <option value="">—</option>{metrics.map((m) => <option key={`${m.collection}:${m.path}`} value={m.path}>{m.label ?? m.path}</option>)}
          </select>
        </label>
      </div>}
      {inst && inst.metrics.length > 12 && <input className={`${inputClass} py-1`} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('series.filterMetrics')} aria-label={t('series.filterMetrics')} />}
      {!s.db && s.metricPath && <p className="text-xs text-hud-muted" data-testid="live-value">{t('series.live')} : <span className="tabular-nums text-hud-text">{fmt(live)}</span></p>}
      <div className="grid grid-cols-4 gap-1.5">
        <label className={label}>{t('series.aggregation')}
          <select className={selCls} value={s.aggregation} onChange={(e) => set({ aggregation: e.target.value as SeriesDef['aggregation'] })}>
            {['avg', 'max', 'min', 'sum', 'last'].map((a) => <option key={a} value={a}>{t(`agg.${a}`)}</option>)}
          </select>
        </label>
        <label className={label}>{t('series.unit')}
          <input className={`${inputClass} py-1`} list="cc-units" value={s.unit} maxLength={12} onChange={(e) => set({ unit: e.target.value })} />
        </label>
        <label className={label}>{t('series.axis')}
          <select className={selCls} value={s.yAxisId} onChange={(e) => set({ yAxisId: e.target.value as 'left' | 'right' })}>
            <option value="left">{t('series.axisLeft')}</option><option value="right">{t('series.axisRight')}</option>
          </select>
        </label>
        <label className={label}>{t('series.multiplier')}
          <input className={`${inputClass} py-1`} type="number" step="any" value={s.multiplier} onChange={(e) => set({ multiplier: numOrUndef(e.target.value) ?? 1 })} />
        </label>
        <label className={label}>{t('series.offset')}
          <input className={`${inputClass} py-1`} type="number" step="any" value={s.offset} onChange={(e) => set({ offset: numOrUndef(e.target.value) ?? 0 })} />
        </label>
        <label className={label}>{t('series.threshold')}
          <input className={`${inputClass} py-1`} type="number" step="any" value={s.thresholdValue ?? ''} onChange={(e) => set({ thresholdValue: numOrUndef(e.target.value) })} />
        </label>
        <label className={label}>{t('series.thresholdColor')}
          <select className={selCls} value={s.thresholdColor ?? 'danger'} onChange={(e) => set({ thresholdColor: e.target.value })}>
            {['danger', 'warn', ...COLORS].map((c) => <option key={c} value={c}>{t(`color.${c}`)}</option>)}
          </select>
        </label>
        <div className={label}>{t('series.color')}
          <div className="flex gap-1 pt-1">
            {COLORS.map((c) => <button key={c} type="button" aria-label={t(`color.${c}`)} aria-pressed={s.color === c} onClick={() => set({ color: c })}
              className={`h-4 w-4 rounded-full border ${s.color === c ? 'border-hud-text' : 'border-hud-border'}`} style={{ background: colorVar(c) }} />)}
          </div>
        </div>
      </div>
    </div>
  );
}

function ProbesEditor({ probes, onChange }: { probes: Probe[]; onChange: (p: Probe[]) => void }) {
  const { t } = useTranslation('mod:custom-charts');
  const [events, setEvents] = useState<string[]>([]);
  const [d, setD] = useState({ label: '', eventName: '', jsonPath: 'payload.', fPath: '', fEq: '' });
  useEffect(() => { void fetchEvents().then(setEvents).catch(() => setEvents([])); }, []);
  const ok = d.label.trim() && d.eventName && d.jsonPath.length > 3 && probes.length < 12;
  return (
    <details className="rounded-md border border-hud-border p-2" data-testid="probes">
      <summary className="cursor-pointer text-sm text-hud-primary">{t('probes.title')} ({probes.length})</summary>
      <p className="mt-1 text-xs text-hud-muted">{t('probes.hint')}</p>
      <ul className="mt-1 flex flex-col gap-1 text-xs">
        {probes.map((p) => (
          <li key={p.id} className="flex items-center gap-1"><span className="min-w-0 flex-1 truncate">{p.label} — {p.eventName} → {p.jsonPath}</span>
            <IconButton icon="trash" label={t('editor.remove')} onClick={() => onChange(probes.filter((x) => x.id !== p.id))} /></li>
        ))}
      </ul>
      <div className="mt-2 grid grid-cols-2 gap-1.5">
        <input className={`${inputClass} py-1`} placeholder={t('probes.label')} aria-label={t('probes.label')} value={d.label} maxLength={60} onChange={(e) => setD({ ...d, label: e.target.value })} />
        <input className={`${inputClass} py-1`} list="cc-events" placeholder={t('probes.eventName')} aria-label={t('probes.eventName')} value={d.eventName} onChange={(e) => setD({ ...d, eventName: e.target.value })} />
        <input className={`${inputClass} py-1`} placeholder={t('probes.jsonPath')} aria-label={t('probes.jsonPath')} value={d.jsonPath} onChange={(e) => setD({ ...d, jsonPath: e.target.value })} />
        <span />
        <input className={`${inputClass} py-1`} placeholder={t('probes.filterPath')} aria-label={t('probes.filterPath')} value={d.fPath} onChange={(e) => setD({ ...d, fPath: e.target.value })} />
        <input className={`${inputClass} py-1`} placeholder={t('probes.filterEquals')} aria-label={t('probes.filterEquals')} value={d.fEq} onChange={(e) => setD({ ...d, fEq: e.target.value })} />
      </div>
      <datalist id="cc-events">{events.map((e) => <option key={e} value={e} />)}</datalist>
      <Button className="mt-2" disabled={!ok} onClick={() => {
        onChange([...probes, { id: `p${Date.now().toString(36)}`, label: d.label.trim(), eventName: d.eventName, jsonPath: d.jsonPath, minIntervalSec: 10, ...(d.fPath ? { filter: { path: d.fPath, equals: d.fEq } } : {}) }]);
        setD({ label: '', eventName: '', jsonPath: 'payload.', fPath: '', fEq: '' });
      }}>{t('probes.add')}</Button>
    </details>
  );
}

export interface EditorProps { instanceId: string; initial: Board; refreshSec: number; onSaved: (b: Board) => void; onClose: () => void; lang: string }

/** Studio : liste des graphiques + éditeur de panneau (gauche), aperçu temps réel du widget (droite). */
export function Editor({ instanceId, initial, refreshSec, onSaved, onClose, lang }: EditorProps) {
  const { t } = useTranslation('mod:custom-charts');
  const [draft, setDraft] = useState<Board>(initial);
  const [sel0, setSel] = useState(0);
  const [range, setRange] = useState<Range>('1h');
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [templates, setTemplates] = useState<TemplateInfo[]>([]);
  const [saving, setSaving] = useState<'idle' | 'busy' | 'error'>('idle');
  const [hover, setHover] = useState<number | null>(null);
  const dragFrom = useRef<number | null>(null);
  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(initial), [draft, initial]);
  const sel = Math.min(sel0, draft.charts.length - 1);
  const chart = draft.charts[sel] as ChartDef | undefined;
  useEffect(() => { void fetchCatalog().then(setCatalog).catch(() => setCatalog({ modules: [] })); void fetchTemplates().then(setTemplates).catch(() => setTemplates([])); }, []);
  const preview = useMemo(() => ({ ...draft, charts: draft.charts.filter((c) => c.series.length && c.series.every((s) => (s.db ? isDbSeriesReady(s) : s.moduleId && s.instanceId && s.metricPath))) }), [draft]);
  const { result } = useQueryData(instanceId, range, { refreshSec, draft: preview, enabled: preview.charts.length > 0 });

  const patchChart = (i: number, p: Partial<ChartDef>) => setDraft((d) => ({ ...d, charts: d.charts.map((c, k) => (k === i ? { ...c, ...p } : c)) }));
  const move = (i: number, dir: -1 | 1) => setDraft((d) => {
    const j = i + dir; if (j < 0 || j >= d.charts.length) return d;
    const charts = d.charts.slice(); [charts[i], charts[j]] = [charts[j], charts[i]]; setSel(j); return { ...d, charts };
  });
  const reorder = (from: number, to: number) => setDraft((d) => {
    if (from === to) return d;
    const charts = d.charts.slice(); const [m] = charts.splice(from, 1); charts.splice(to, 0, m); setSel(to); return { ...d, charts };
  });
  const add = () => { setDraft((d) => (d.charts.length >= 6 ? d : { ...d, charts: [...d.charts, emptyChart(d.charts.length)] })); setSel(draft.charts.length); };
  const dup = (i: number) => setDraft((d) => (d.charts.length >= 6 ? d : { ...d, charts: [...d.charts, { ...structuredClone(d.charts[i]), id: `c${Date.now().toString(36)}` }] }));
  const patchSeries = (si: number, s: SeriesDef) => chart && patchChart(sel, { series: chart.series.map((x, k) => (k === si ? s : x)) });

  const save = async () => {
    setSaving('busy');
    try { onSaved(await saveBoard(instanceId, draft)); setSaving('idle'); } catch { setSaving('error'); }
  };
  const applyTemplate = (tpl: TemplateInfo) => setDraft((d) => ({ ...d, cols: tpl.board.cols, charts: [...d.charts, ...tpl.board.charts.map((c, i) => ({ ...emptyChart(i), ...c, id: `${c.id}${Date.now().toString(36)}` }))].slice(0, 6) }));

  return (
    <div className="flex h-full min-h-0 flex-col gap-2" data-testid="charts-editor">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" onClick={() => void save()} disabled={!dirty || saving === 'busy'}>{t('editor.save')}</Button>
        <Button onClick={onClose}>{t('editor.close')}</Button>
        {dirty && <span className="text-xs text-hud-warn" data-testid="dirty">{t('editor.unsaved')}</span>}
        {saving === 'error' && <span className="text-xs text-hud-danger">{t('editor.saveError')}</span>}
        <label className="ml-auto flex items-center gap-1 text-xs text-hud-muted">{t('editor.columns')}
          <select className={`${selCls} w-16`} value={draft.cols} onChange={(e) => setDraft({ ...draft, cols: Number(e.target.value) as Board['cols'] })}>{[1, 2, 3, 4].map((c) => <option key={c} value={c}>{c}</option>)}</select>
        </label>
      </div>
      <div className="grid min-h-0 flex-1 gap-3 lg:grid-cols-[minmax(22rem,30rem)_minmax(0,1fr)]">
        <div className="flex min-h-0 flex-col gap-2 overflow-auto pr-1">
          <ul className="flex flex-col gap-1" aria-label={t('editor.charts')}>
            {draft.charts.map((c, i) => (
              <li key={c.id} draggable onDragStart={() => { dragFrom.current = i; }} onDragOver={(e) => e.preventDefault()} onDrop={() => { if (dragFrom.current !== null) reorder(dragFrom.current, i); dragFrom.current = null; }}
                className={`flex items-center gap-1 rounded-md border px-2 py-1 text-sm ${i === sel ? 'border-hud-accent bg-hud-surface-strong' : 'border-hud-border'}`}>
                <button type="button" className="min-w-0 flex-1 truncate text-left" onClick={() => setSel(i)}>{(lang.startsWith('fr') ? c.title.fr : c.title.en) || t('editor.untitled', { n: i + 1 })} <span className="text-xs text-hud-muted">· {t(`type.${c.chartType}`)}</span></button>
                <IconButton icon="chevronUp" label={t('editor.moveUp')} onClick={() => move(i, -1)} disabled={i === 0} />
                <IconButton icon="chevronDown" label={t('editor.moveDown')} onClick={() => move(i, 1)} disabled={i === draft.charts.length - 1} />
                <IconButton icon="copy" label={t('editor.duplicate')} onClick={() => dup(i)} disabled={draft.charts.length >= 6} />
                <IconButton icon="trash" label={t('editor.remove')} onClick={() => setDraft((d) => ({ ...d, charts: d.charts.filter((_, k) => k !== i) }))} />
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={add} disabled={draft.charts.length >= 6}>{t('editor.addChart')}</Button>
            {draft.charts.length >= 6 && <span className="text-xs text-hud-muted">{t('editor.maxCharts')}</span>}
          </div>
          <details className="rounded-md border border-hud-border p-2" data-testid="templates">
            <summary className="cursor-pointer text-sm text-hud-primary">{t('templates.title')}</summary>
            <ul className="mt-1 flex flex-col gap-1">
              {templates.map((tp) => (
                <li key={tp.id} className="flex items-center gap-2 text-sm">
                  <span className="min-w-0 flex-1"><span className="block truncate">{t(`templates.${tp.id}.name`)}</span><span className="block truncate text-xs text-hud-muted">{tp.available ? t(`templates.${tp.id}.desc`) : t('templates.unavailable')}</span></span>
                  <Button disabled={!tp.available || draft.charts.length >= 6} onClick={() => applyTemplate(tp)}>{t('templates.apply')}</Button>
                </li>
              ))}
            </ul>
          </details>
          <ProbesEditor probes={draft.probes} onChange={(probes) => setDraft({ ...draft, probes })} />
          {chart && (
            <div className="flex flex-col gap-2 rounded-md border border-hud-accent p-2" data-testid="chart-editor">
              <div className="grid grid-cols-2 gap-1.5">
                <label className={label}>{t('chart.titleFr')}<input className={`${inputClass} py-1`} value={chart.title.fr} maxLength={80} onChange={(e) => patchChart(sel, { title: { ...chart.title, fr: e.target.value } })} /></label>
                <label className={label}>{t('chart.titleEn')}<input className={`${inputClass} py-1`} value={chart.title.en} maxLength={80} onChange={(e) => patchChart(sel, { title: { ...chart.title, en: e.target.value } })} /></label>
              </div>
              <div className="flex flex-wrap gap-1" role="group" aria-label={t('chart.type')}>
                {TYPES.map((ty) => <button key={ty} type="button" aria-pressed={chart.chartType === ty} onClick={() => patchChart(sel, { chartType: ty })}
                  className={`rounded-md border px-2 py-0.5 text-xs ${chart.chartType === ty ? 'border-hud-accent bg-hud-accent text-hud-accent-contrast' : 'border-hud-border text-hud-muted'}`}>{t(`type.${ty}`)}</button>)}
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                <label className={label}>{t('chart.span')}<select className={selCls} value={chart.gridSpan} onChange={(e) => patchChart(sel, { gridSpan: Number(e.target.value) as 1 | 2 })}><option value={1}>1</option><option value={2}>2</option></select></label>
                <label className={label}>{t('chart.height')}<select className={selCls} value={chart.height} onChange={(e) => patchChart(sel, { height: e.target.value as ChartDef['height'] })}>{['compact', 'normal', 'tall'].map((h) => <option key={h} value={h}>{t(`height.${h}`)}</option>)}</select></label>
                <label className={label}>{t('chart.fill')}<select className={selCls} value={chart.fill} onChange={(e) => patchChart(sel, { fill: e.target.value as 'null' | 'linear' })}><option value="null">{t('chart.fillNull')}</option><option value="linear">{t('chart.fillLinear')}</option></select></label>
              </div>
              <div className="flex flex-wrap gap-3 text-xs text-hud-muted">
                <label className="flex items-center gap-1"><input type="checkbox" checked={chart.smooth} onChange={(e) => patchChart(sel, { smooth: e.target.checked })} />{t('chart.smooth')}</label>
                <label className="flex items-center gap-1"><input type="checkbox" checked={chart.stacked} onChange={(e) => patchChart(sel, { stacked: e.target.checked })} />{t('chart.stacked')}</label>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {(['yLeft', 'yRight'] as const).flatMap((ax) => (['min', 'max'] as const).map((k) => (
                  <label key={ax + k} className={label}>{t(`chart.${ax}`)} {t(`chart.${k}`)}
                    <input className={`${inputClass} py-1`} type="number" step="any" value={chart[ax]?.[k] ?? ''} onChange={(e) => { const v = numOrUndef(e.target.value); const cur = { ...(chart[ax] ?? {}) }; if (v === undefined) delete cur[k]; else cur[k] = v; patchChart(sel, { [ax]: cur }); }} />
                  </label>
                )))}
              </div>
              {chart.series.map((s, si) => (
                <SeriesEditor key={s.id ?? si} s={s} catalog={catalog} onChange={(x) => patchSeries(si, x)}
                  onRemove={() => patchChart(sel, { series: chart.series.filter((_, k) => k !== si) })}
                  onMove={(dir) => { const j = si + dir; if (j < 0 || j >= chart.series.length) return; const arr = chart.series.slice(); [arr[si], arr[j]] = [arr[j], arr[si]]; patchChart(sel, { series: arr }); }} />
              ))}
              <Button disabled={chart.series.length >= 6} onClick={() => patchChart(sel, { series: [...chart.series, emptySeries(chart.series.length)] })}>{t('editor.addSeries')}</Button>
              <datalist id="cc-units">{UNITS.map((u) => <option key={u} value={u} />)}</datalist>
            </div>
          )}
        </div>
        <div className="flex min-h-0 flex-col gap-2 overflow-auto" data-testid="editor-preview">
          <div className="flex items-center gap-2 text-xs text-hud-muted">
            <span>{t('editor.preview')}</span>
            <select className={`${selCls} w-20`} value={range} onChange={(e) => setRange(e.target.value as Range)} aria-label={t('range.label')}>{RANGES.map((r) => <option key={r} value={r}>{t(`range.${r}`)}</option>)}</select>
          </div>
          {draft.charts.length ? <BoardGrid board={draft} result={result} hover={hover} onHover={setHover} lang={lang} /> : <p className="text-sm text-hud-muted">{t('widget.empty')}</p>}
        </div>
      </div>
    </div>
  );
}
