import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, HudPanel, IntegrationPicker, inputClass } from '@ologicos/sdk';
import { api, useLoad } from './api';
import { Paper } from './Paper';
import DeliveryPanel, { recipientsValid } from './DeliveryPanel';
import DatabaseSectionEditor, { emptyDatabaseConfig, isDatabaseConfigComplete } from './DatabaseSectionEditor';
import { CATEGORIES, SECTION_TYPES, type DbSectionConfig, type Doc, type Lang, type MetricSource, type Section, type SectionType, type SourceInfo, type Template, type TemplateInput } from './types';

const bi = (n: { fr: string; en: string }, lang: Lang) => n[lang] ?? n.en;
const uid = () => `s${Math.random().toString(36).slice(2, 9)}`;
export const emptyTemplate = (): TemplateInput => ({
  name: { fr: '', en: '' }, description: '', category: 'infrastructure', favorite: false,
  branding: { title: { fr: '', en: '' }, subtitle: { fr: '', en: '' }, logo: 'default', orientation: 'portrait', format: 'A4', toc: true, footerPagination: true },
  sections: [{ id: uid(), type: 'executive-summary', config: { markdown: '', ai: false } }],
  schedule: { enabled: false, frequency: 'weekly', dayOfWeek: 1, dayOfMonth: 1, hour: 6, periodDays: 7 },
  delivery: null,
});
const defaultConfig = (type: SectionType): Section['config'] => ({
  'executive-summary': { markdown: '', ai: false }, 'text-notes': { markdown: '' }, 'kpi-grid': { items: [] }, 'module-table': { sourceId: '', columns: [], limit: 100 },
  'chart-block': { range: '7d', series: [] }, 'alerts-digest': { modules: [], minSeverity: 'warning' },
  database_query_report: emptyDatabaseConfig(),
}[type]);
const incomplete = (s: Section) => s.type === 'database_query_report' && !isDatabaseConfigComplete(s.config);
type PanelId = 'info' | 'sections' | 'schedule' | 'delivery';
/** Section repliable (une seule ouverte à la fois) ; le contenu reste monté (état et tests préservés) mais masqué. */
function Collapsible({ id, title, summary, open, onToggle, children }: { id: PanelId; title: string; summary?: string; open: boolean; onToggle: (id: PanelId) => void; children: React.ReactNode }) {
  return (
    <section className={`shrink-0 rounded-md border bg-hud-surface ${open ? 'border-hud-accent' : 'border-hud-border'}`} data-testid={`rb-panel-${id}`}>
      <button type="button" aria-expanded={open} aria-controls={`rb-panel-body-${id}`} onClick={() => onToggle(id)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs uppercase tracking-wider text-hud-primary">
        <span aria-hidden className="w-3">{open ? '▾' : '▸'}</span>
        <span className="flex-1 truncate">{title}</span>
        {summary && <span className="truncate text-hud-muted normal-case tracking-normal">{summary}</span>}
      </button>
      <div id={`rb-panel-body-${id}`} hidden={!open} className="border-t border-hud-border p-3">{children}</div>
    </section>
  );
}
const Field = ({ label, children }: { label: string; children: React.ReactNode }) => <label className="flex flex-col gap-1 text-xs text-hud-muted">{label}{children}</label>;

function SectionEditor({ instanceId, s, onChange, sources, metric, lang }: { instanceId: string; s: Section; onChange: (c: Section) => void; sources: SourceInfo[]; metric: MetricSource[]; lang: Lang }) {
  const { t } = useTranslation('mod:report-builder');
  const c = s.config; const set = (patch: Section['config']) => onChange({ ...s, config: { ...c, ...patch } });
  switch (s.type) {
    case 'database_query_report':
      return <DatabaseSectionEditor instanceId={instanceId} config={c as DbSectionConfig} lang={lang} onChange={(config) => onChange({ ...s, config })} />;
    case 'executive-summary': case 'text-notes':
      return <div className="flex flex-col gap-2">
        <textarea className={`${inputClass} min-h-24`} value={c.markdown ?? ''} maxLength={s.type === 'text-notes' ? 8000 : 4000} onChange={(e) => set({ markdown: e.target.value })} aria-label={t('builder.markdown')} placeholder={t('builder.markdownHint')} />
        {s.type === 'executive-summary' && <label className="flex items-center gap-2 text-xs text-hud-muted"><input type="checkbox" checked={!!c.ai} onChange={(e) => set({ ai: e.target.checked })} />{t('builder.ai')}</label>}
      </div>;
    case 'kpi-grid': {
      const items: { sourceId: string; kpi: string }[] = c.items ?? [];
      const all = sources.flatMap((x) => x.kpis.map((k) => ({ value: `${x.id}|${k.key}`, label: `${bi(x.label, lang)} — ${bi(k.label, lang)}` })));
      return <div className="flex flex-col gap-2">
        {items.map((it, i) => (
          <div key={i} className="flex gap-2">
            <select className={inputClass} aria-label={t('builder.kpi')} value={`${it.sourceId}|${it.kpi}`} onChange={(e) => { const [sourceId, kpi] = e.target.value.split('|'); set({ items: items.map((x, j) => (j === i ? { sourceId, kpi } : x)) }); }}>
              {all.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            <Button onClick={() => set({ items: items.filter((_, j) => j !== i) })} aria-label={t('builder.remove')}>✕</Button>
          </div>
        ))}
        {items.length < 6 && all.length > 0 && <Button onClick={() => { const [sourceId, kpi] = all[0].value.split('|'); set({ items: [...items, { sourceId, kpi }] }); }}>{t('builder.addKpi')}</Button>}
        {items.length < 2 && <p className="text-xs text-hud-warn">{t('builder.kpiMin')}</p>}
      </div>;
    }
    case 'module-table': {
      const src = sources.find((x) => x.id === c.sourceId);
      return <div className="flex flex-col gap-2">
        <select className={inputClass} aria-label={t('builder.source')} value={c.sourceId} onChange={(e) => { const n = sources.find((x) => x.id === e.target.value); set({ sourceId: e.target.value, columns: n ? n.columns.slice(0, 6).map((x) => x.key) : [] }); }}>
          <option value="">{t('builder.pickSource')}</option>
          {sources.map((x) => <option key={x.id} value={x.id}>{bi(x.label, lang)}</option>)}
        </select>
        {src && <fieldset className="flex flex-wrap gap-x-3 gap-y-1 text-xs"><legend className="text-hud-muted">{t('builder.columns')}</legend>
          {src.columns.map((col) => <label key={col.key} className="flex items-center gap-1"><input type="checkbox" checked={(c.columns as string[]).includes(col.key)} onChange={(e) => set({ columns: e.target.checked ? [...c.columns, col.key] : c.columns.filter((k: string) => k !== col.key) })} />{bi(col.label, lang)}</label>)}
        </fieldset>}
        <Field label={t('builder.limit')}><input type="number" min={1} max={500} className={inputClass} value={c.limit ?? 100} onChange={(e) => set({ limit: Math.min(500, Math.max(1, Number(e.target.value) || 1)) })} /></Field>
      </div>;
    }
    case 'chart-block': {
      const series: Record<string, string>[] = c.series ?? [];
      const upd = (i: number, patch: Record<string, string>) => set({ series: series.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
      return <div className="flex flex-col gap-2">
        <Field label={t('builder.range')}><select className={inputClass} value={c.range} onChange={(e) => set({ range: e.target.value })}>{['24h', '7d', '30d'].map((r) => <option key={r} value={r}>{t(`builder.ranges.${r}`)}</option>)}</select></Field>
        {series.map((x, i) => {
          const m = metric.find((q) => q.moduleId === x.moduleId);
          return <div key={i} className="grid gap-1 rounded-md border border-hud-border p-2 sm:grid-cols-2">
            <select className={inputClass} aria-label={t('builder.module')} value={x.moduleId} onChange={(e) => upd(i, { moduleId: e.target.value, instanceId: metric.find((q) => q.moduleId === e.target.value)?.instances[0]?.id ?? '' })}>
              {metric.map((q) => <option key={q.moduleId} value={q.moduleId}>{q.moduleId}</option>)}
            </select>
            <select className={inputClass} aria-label={t('builder.instance')} value={x.instanceId} onChange={(e) => upd(i, { instanceId: e.target.value })}>{(m?.instances ?? []).map((q) => <option key={q.id} value={q.id}>{q.name}</option>)}</select>
            <input className={inputClass} aria-label={t('builder.metricPath')} placeholder="totals.cpuPct" value={x.metricPath} onChange={(e) => upd(i, { metricPath: e.target.value, label: x.label || e.target.value })} />
            <input className={inputClass} aria-label={t('builder.label')} placeholder={t('builder.label')} value={x.label} maxLength={60} onChange={(e) => upd(i, { label: e.target.value })} />
            <input className={inputClass} aria-label={t('builder.unit')} placeholder={t('builder.unit')} value={x.unit} maxLength={12} onChange={(e) => upd(i, { unit: e.target.value })} />
            <div className="flex gap-2"><select className={inputClass} aria-label={t('builder.aggregation')} value={x.aggregation} onChange={(e) => upd(i, { aggregation: e.target.value })}>{['avg', 'max', 'min', 'last'].map((a) => <option key={a} value={a}>{t(`builder.agg.${a}`)}</option>)}</select>
              <Button onClick={() => set({ series: series.filter((_, j) => j !== i) })} aria-label={t('builder.remove')}>✕</Button></div>
          </div>;
        })}
        {series.length < 6 && metric.length > 0 && <Button onClick={() => set({ series: [...series, { moduleId: metric[0].moduleId, instanceId: metric[0].instances[0]?.id ?? '', metricPath: '', label: '', unit: '', aggregation: 'avg' }] })}>{t('builder.addSeries')}</Button>}
        {!metric.length && <p className="text-xs text-hud-muted">{t('builder.noMetrics')}</p>}
      </div>;
    }
    case 'alerts-digest': {
      const mods = [...new Set([...sources.map((x) => x.moduleId), ...metric.map((x) => x.moduleId)])].sort();
      return <div className="flex flex-col gap-2">
        <Field label={t('builder.minSeverity')}><select className={inputClass} value={c.minSeverity} onChange={(e) => set({ minSeverity: e.target.value })}>{['warning', 'error', 'critical'].map((v) => <option key={v} value={v}>{t(`builder.severity.${v}`)}</option>)}</select></Field>
        <fieldset className="flex flex-wrap gap-x-3 gap-y-1 text-xs"><legend className="text-hud-muted">{t('builder.alertModules')}</legend>
          {mods.map((m) => <label key={m} className="flex items-center gap-1"><input type="checkbox" checked={(c.modules as string[]).includes(m)} onChange={(e) => set({ modules: e.target.checked ? [...c.modules, m] : c.modules.filter((x: string) => x !== m) })} />{m}</label>)}
        </fieldset>
        <p className="text-xs text-hud-muted">{t('builder.alertAll')}</p>
      </div>;
    }
  }
}

/** Constructeur visuel : métadonnées, blocs ordonnables (↑/↓ ou glisser), planification, aperçu en direct. */
export default function Builder({ instanceId, initial, editing, lang, onSaved, onCancel }: { instanceId: string; initial: TemplateInput; editing: Template | null; lang: Lang; onSaved: (t: Template) => void; onCancel: () => void }) {
  const { t } = useTranslation('mod:report-builder');
  const sources = useLoad(instanceId, api.sources).data ?? [];
  const metric = useLoad(instanceId, api.metricSources).data ?? [];
  const [tpl, setTpl] = useState<TemplateInput>(initial);
  const [panel, setPanel] = useState<PanelId | null>('info');
  const togglePanel = (id: PanelId) => setPanel((p) => (p === id ? null : id));
  const [open, setOpen] = useState<string | null>(initial.sections[0]?.id ?? null);
  const [preview, setPreview] = useState<{ doc: Doc | null; loading: boolean; error: boolean }>({ doc: null, loading: false, error: false });
  const [previewDays, setPreviewDays] = useState(7);
  const [saving, setSaving] = useState(false); const [error, setError] = useState('');
  const drag = useRef<number | null>(null);

  const patch = (p: Partial<TemplateInput>) => setTpl((x) => ({ ...x, ...p }));
  const move = (i: number, d: number) => setTpl((x) => { const s = [...x.sections]; const j = i + d; if (j < 0 || j >= s.length) return x; [s[i], s[j]] = [s[j], s[i]]; return { ...x, sections: s }; });
  const addSection = (type: SectionType) => { const id = uid(); setTpl((x) => ({ ...x, sections: [...x.sections, { id, type, config: defaultConfig(type) }] })); setOpen(id); };
  const valid = useMemo(() => tpl.name.fr.trim() && tpl.name.en.trim() && tpl.sections.length > 0, [tpl]);
  const unfinished = tpl.sections.some(incomplete);

  // Aperçu en direct (non archivé), temporisé. Un modèle encore invalide n'est pas envoyé.
  useEffect(() => {
    // Une section de base de données en cours de configuration n'empêche pas d'apercevoir le reste.
    const sections = tpl.sections.filter((s) => !incomplete(s));
    if (!valid || !sections.length) return;
    const h = window.setTimeout(() => {
      setPreview((p) => ({ ...p, loading: true }));
      const body: TemplateInput = { ...tpl, sections, branding: { ...tpl.branding, title: { fr: tpl.branding.title.fr || tpl.name.fr, en: tpl.branding.title.en || tpl.name.en } } };
      api.preview(instanceId, body, previewDays, lang).then((doc) => setPreview({ doc, loading: false, error: false })).catch(() => setPreview((p) => ({ ...p, loading: false, error: true })));
    }, 900);
    return () => window.clearTimeout(h);
  }, [tpl, valid, previewDays, instanceId, lang]);

  const save = async () => {
    setSaving(true); setError('');
    try {
      const body: TemplateInput = { ...tpl, branding: { ...tpl.branding, title: { fr: tpl.branding.title.fr || tpl.name.fr, en: tpl.branding.title.en || tpl.name.en } } };
      onSaved(await api.saveTemplate(instanceId, body, editing?.id));
    } catch { setError(t('builder.saveError')); } finally { setSaving(false); }
  };
  const sch = tpl.schedule; const br = tpl.branding;

  return (
    <div className="grid h-full min-h-0 gap-3 lg:grid-cols-[minmax(22rem,30rem)_1fr]">
      <div className="flex min-h-0 flex-col gap-2 overflow-auto">
        <Collapsible id="info" title={editing ? t('builder.editTitle') : t('builder.newTitle')} summary={bi(tpl.name, lang)} open={panel === 'info'} onToggle={togglePanel}>
          <div className="flex flex-col gap-2 text-sm">
            <div className="grid grid-cols-2 gap-2">
              <Field label={t('builder.nameFr')}><input className={inputClass} value={tpl.name.fr} maxLength={120} onChange={(e) => patch({ name: { ...tpl.name, fr: e.target.value } })} /></Field>
              <Field label={t('builder.nameEn')}><input className={inputClass} value={tpl.name.en} maxLength={120} onChange={(e) => patch({ name: { ...tpl.name, en: e.target.value } })} /></Field>
            </div>
            <Field label={t('builder.description')}><input className={inputClass} value={tpl.description} maxLength={500} onChange={(e) => patch({ description: e.target.value })} /></Field>
            <Field label={t('builder.category')}><select className={inputClass} value={tpl.category} onChange={(e) => patch({ category: e.target.value as TemplateInput['category'] })}>{CATEGORIES.map((c) => <option key={c} value={c}>{t(`categories.${c}`)}</option>)}</select></Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label={t('builder.docTitleFr')}><input className={inputClass} value={br.title.fr} onChange={(e) => patch({ branding: { ...br, title: { ...br.title, fr: e.target.value } } })} /></Field>
              <Field label={t('builder.docTitleEn')}><input className={inputClass} value={br.title.en} onChange={(e) => patch({ branding: { ...br, title: { ...br.title, en: e.target.value } } })} /></Field>
              <Field label={t('builder.subtitleFr')}><input className={inputClass} value={br.subtitle.fr} onChange={(e) => patch({ branding: { ...br, subtitle: { ...br.subtitle, fr: e.target.value } } })} /></Field>
              <Field label={t('builder.subtitleEn')}><input className={inputClass} value={br.subtitle.en} onChange={(e) => patch({ branding: { ...br, subtitle: { ...br.subtitle, en: e.target.value } } })} /></Field>
              <Field label={t('builder.orientation')}><select className={inputClass} value={br.orientation} onChange={(e) => patch({ branding: { ...br, orientation: e.target.value as 'portrait' | 'landscape' } })}><option value="portrait">{t('builder.portrait')}</option><option value="landscape">{t('builder.landscape')}</option></select></Field>
              <Field label={t('builder.format')}><select className={inputClass} value={br.format} onChange={(e) => patch({ branding: { ...br, format: e.target.value as 'A4' | 'Letter' } })}><option value="A4">A4</option><option value="Letter">Letter</option></select></Field>
              <Field label={t('builder.logo')}><select className={inputClass} value={br.logo} onChange={(e) => patch({ branding: { ...br, logo: e.target.value as 'default' | 'custom' } })}><option value="default">{t('builder.logoDefault')}</option><option value="custom">{t('builder.logoCustom')}</option></select></Field>
            </div>
            <div className="flex flex-wrap gap-4 text-xs text-hud-muted">
              <label className="flex items-center gap-1"><input type="checkbox" checked={br.toc} onChange={(e) => patch({ branding: { ...br, toc: e.target.checked } })} />{t('builder.toc')}</label>
              <label className="flex items-center gap-1"><input type="checkbox" checked={br.footerPagination} onChange={(e) => patch({ branding: { ...br, footerPagination: e.target.checked } })} />{t('builder.pagination')}</label>
              <label className="flex items-center gap-1"><input type="checkbox" checked={tpl.favorite} onChange={(e) => patch({ favorite: e.target.checked })} />{t('builder.favorite')}</label>
            </div>
          </div>
        </Collapsible>

        <Collapsible id="sections" title={t('builder.sections')} summary={String(tpl.sections.length)} open={panel === 'sections'} onToggle={togglePanel}>
          <ol className="flex flex-col gap-2" data-testid="rb-sections">
            {tpl.sections.map((s, i) => (
              <li key={s.id} onDragOver={(e) => e.preventDefault()}
                onDrop={() => { const from = drag.current; drag.current = null; if (from !== null && from !== i) setTpl((x) => { const a = [...x.sections]; const [m] = a.splice(from, 1); a.splice(i, 0, m); return { ...x, sections: a }; }); }}
                className="rounded-md border border-hud-border bg-hud-surface">
                {/* Seule la ligne de titre est une poignée : une carte entière `draggable` empêche de sélectionner le texte de ses champs. */}
                <div className="flex cursor-grab items-center gap-1 p-2 active:cursor-grabbing" draggable onDragStart={() => { drag.current = i; }}>
                  <button type="button" className="min-w-0 flex-1 truncate text-left text-sm text-hud-primary" aria-expanded={open === s.id} onClick={() => setOpen(open === s.id ? null : s.id)}>{i + 1}. {t(`blocks.${s.type}`)}{s.title ? ` — ${bi(s.title, lang)}` : ''}</button>
                  <Button onClick={() => move(i, -1)} disabled={i === 0} aria-label={t('builder.moveUp')}>↑</Button>
                  <Button onClick={() => move(i, 1)} disabled={i === tpl.sections.length - 1} aria-label={t('builder.moveDown')}>↓</Button>
                  <Button onClick={() => setTpl((x) => ({ ...x, sections: x.sections.filter((q) => q.id !== s.id) }))} aria-label={t('builder.remove')}>✕</Button>
                </div>
                {open === s.id && (
                  <div className="flex flex-col gap-2 border-t border-hud-border p-2">
                    <div className="grid grid-cols-2 gap-2">
                      <Field label={t('builder.sectionTitleFr')}><input className={inputClass} value={s.title?.fr ?? ''} maxLength={120} onChange={(e) => setTpl((x) => ({ ...x, sections: x.sections.map((q) => (q.id === s.id ? { ...q, title: { fr: e.target.value, en: q.title?.en ?? e.target.value } } : q)) }))} /></Field>
                      <Field label={t('builder.sectionTitleEn')}><input className={inputClass} value={s.title?.en ?? ''} maxLength={120} onChange={(e) => setTpl((x) => ({ ...x, sections: x.sections.map((q) => (q.id === s.id ? { ...q, title: { fr: q.title?.fr ?? e.target.value, en: e.target.value } } : q)) }))} /></Field>
                    </div>
                    <SectionEditor instanceId={instanceId} s={s} sources={sources} metric={metric} lang={lang} onChange={(n) => setTpl((x) => ({ ...x, sections: x.sections.map((q) => (q.id === s.id ? n : q)) }))} />
                  </div>
                )}
              </li>
            ))}
          </ol>
          <div className="mt-2 flex flex-wrap gap-1" role="group" aria-label={t('builder.addBlock')}>
            {SECTION_TYPES.map((x) => <Button key={x} onClick={() => addSection(x)} disabled={tpl.sections.length >= 30}>+ {t(`blocks.${x}`)}</Button>)}
          </div>
        </Collapsible>

        <Collapsible id="schedule" title={t('builder.schedule')} summary={sch.enabled ? t(`builder.frequency.${sch.frequency}`) : undefined} open={panel === 'schedule'} onToggle={togglePanel}>
          <div className="flex flex-col gap-2 text-sm">
            <label className="flex items-center gap-2"><input type="checkbox" checked={sch.enabled} onChange={(e) => patch({ schedule: { ...sch, enabled: e.target.checked } })} />{t('builder.scheduleEnable')}</label>
            {sch.enabled && <div className="grid grid-cols-2 gap-2">
              <Field label={t('builder.frequencyLabel')}><select className={inputClass} value={sch.frequency} onChange={(e) => patch({ schedule: { ...sch, frequency: e.target.value as Template['schedule']['frequency'] } })}>{['daily', 'weekly', 'monthly'].map((f) => <option key={f} value={f}>{t(`builder.frequency.${f}`)}</option>)}</select></Field>
              <Field label={t('builder.hour')}><input type="number" min={0} max={23} className={inputClass} value={sch.hour} onChange={(e) => patch({ schedule: { ...sch, hour: Math.min(23, Math.max(0, Number(e.target.value) || 0)) } })} /></Field>
              {sch.frequency === 'weekly' && <Field label={t('builder.dayOfWeek')}><select className={inputClass} value={sch.dayOfWeek} onChange={(e) => patch({ schedule: { ...sch, dayOfWeek: Number(e.target.value) } })}>{[0, 1, 2, 3, 4, 5, 6].map((d) => <option key={d} value={d}>{t(`builder.days.${d}`)}</option>)}</select></Field>}
              {sch.frequency === 'monthly' && <Field label={t('builder.dayOfMonth')}><input type="number" min={1} max={28} className={inputClass} value={sch.dayOfMonth} onChange={(e) => patch({ schedule: { ...sch, dayOfMonth: Math.min(28, Math.max(1, Number(e.target.value) || 1)) } })} /></Field>}
              <Field label={t('builder.periodDays')}><input type="number" min={1} max={90} className={inputClass} value={sch.periodDays} onChange={(e) => patch({ schedule: { ...sch, periodDays: Math.min(90, Math.max(1, Number(e.target.value) || 1)) } })} /></Field>
            </div>}
            {sch.enabled && <p className="text-xs text-hud-muted">{t('builder.notifyHint')}</p>}
          </div>
        </Collapsible>

        <Collapsible id="delivery" title={t('delivery.title')} open={panel === 'delivery'} onToggle={togglePanel}>
          <DeliveryPanel instanceId={instanceId} value={tpl.delivery} onChange={(delivery) => patch({ delivery })} />
        </Collapsible>

        <div className="flex items-center gap-2">
          <Button variant="primary" onClick={save} disabled={!valid || unfinished || saving || !recipientsValid(tpl.delivery?.email?.to.join(' ') ?? '') || (!!tpl.delivery?.print && !tpl.delivery.print.printerInstanceId)}>{saving ? t('builder.saving') : t('builder.save')}</Button>
          <Button onClick={onCancel}>{t('cancel')}</Button>
          {!valid && <span className="text-xs text-hud-warn">{t('builder.nameRequired')}</span>}
          {valid && unfinished && <span className="text-xs text-hud-warn">{t('db.unfinished')}</span>}
          {error && <span className="text-xs text-hud-danger" role="alert">{error}</span>}
        </div>
      </div>

      <HudPanel title={t('builder.preview')} className="min-h-0 overflow-hidden"
        actions={<select className={`${inputClass} w-auto`} value={previewDays} onChange={(e) => setPreviewDays(Number(e.target.value))} aria-label={t('library.period')}>{[1, 7, 30].map((d) => <option key={d} value={d}>{t(`library.periods.${d}`)}</option>)}</select>}>
        <div className="h-full overflow-auto" data-testid="rb-preview">
          {preview.loading && <p className="text-xs text-hud-muted">{t('builder.previewLoading')}</p>}
          {preview.error && <p className="text-xs text-hud-danger" role="alert">{t('builder.previewError')}</p>}
          {preview.doc ? <Paper doc={preview.doc} /> : !preview.loading && <p className="text-sm text-hud-muted">{t('builder.previewEmpty')}</p>}
        </div>
      </HudPanel>
    </div>
  );
}
