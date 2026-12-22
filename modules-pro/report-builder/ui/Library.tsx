import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, HudPanel, inputClass, useAuthRole } from '@ologicos/sdk';
import { api, useLoad } from './api';
import type { Lang, Preset, Template, TemplateInput } from './types';

type Period = '1' | '7' | '30' | 'custom';
const bi = (n: { fr: string; en: string }, lang: Lang) => n[lang] ?? n.en;

function GenerateForm({ busy, onGenerate, onCancel, defaultAi, hasDelivery }: { busy: boolean; defaultAi: boolean; hasDelivery: boolean; onGenerate: (p: { periodDays?: number; from?: string; to?: string; includeAi: boolean; deliver: boolean }) => void; onCancel: () => void }) {
  const { t } = useTranslation('mod:report-builder');
  const [period, setPeriod] = useState<Period>('7');
  const [from, setFrom] = useState(''); const [to, setTo] = useState(''); const [ai, setAi] = useState(defaultAi); const [deliver, setDeliver] = useState(false);
  const invalid = period === 'custom' && (!from || !to || to <= from);
  return (
    <div className="mt-2 flex flex-col gap-2 border-t border-hud-border pt-2 text-sm" data-testid="rb-generate-form">
      <div className="flex flex-wrap gap-1" role="group" aria-label={t('library.period')}>
        {(['1', '7', '30', 'custom'] as Period[]).map((p) => (
          <button key={p} type="button" aria-pressed={period === p} onClick={() => setPeriod(p)}
            className={`rounded-md border px-2 py-0.5 text-xs ${period === p ? 'border-hud-accent bg-hud-accent text-hud-accent-contrast' : 'border-hud-border text-hud-muted hover:text-hud-text'}`}>{t(`library.periods.${p}`)}</button>
        ))}
      </div>
      {period === 'custom' && (
        <div className="flex gap-2">
          <input type="datetime-local" className={inputClass} value={from} onChange={(e) => setFrom(e.target.value)} aria-label={t('library.from')} />
          <input type="datetime-local" className={inputClass} value={to} onChange={(e) => setTo(e.target.value)} aria-label={t('library.to')} />
        </div>
      )}
      <label className="flex items-center gap-2 text-xs text-hud-muted"><input type="checkbox" checked={ai} onChange={(e) => setAi(e.target.checked)} />{t('library.includeAi')}</label>
      {hasDelivery && <label className="flex items-center gap-2 text-xs text-hud-muted"><input type="checkbox" checked={deliver} onChange={(e) => setDeliver(e.target.checked)} />{t('library.deliver')}</label>}
      <div className="flex gap-2">
        <Button variant="primary" disabled={busy || invalid} onClick={() => onGenerate(period === 'custom' ? { from: new Date(from).toISOString(), to: new Date(to).toISOString(), includeAi: ai, deliver } : { periodDays: Number(period), includeAi: ai, deliver })}>{busy ? t('library.generating') : t('library.generate')}</Button>
        <Button onClick={onCancel}>{t('cancel')}</Button>
      </div>
    </div>
  );
}

function Logo({ instanceId, canEdit }: { instanceId: string; canEdit: boolean }) {
  const { t } = useTranslation('mod:report-builder');
  const logo = useLoad(instanceId, api.logo);
  const [err, setErr] = useState(false);
  const pick = (f: File | undefined) => {
    if (!f) return;
    const r = new FileReader();
    r.onload = () => { api.setLogo(instanceId, String(r.result)).then(() => { setErr(false); void logo.reload(); }).catch(() => setErr(true)); };
    r.readAsDataURL(f);
  };
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      {logo.data?.dataUri ? <img src={logo.data.dataUri} alt={t('settings.logo')} className="h-10 w-10 object-contain" /> : <span className="text-hud-muted">{t('settings.defaultLogo')}</span>}
      {canEdit && <>
        <input type="file" accept="image/png,image/jpeg,image/svg+xml" onChange={(e) => pick(e.target.files?.[0])} aria-label={t('settings.upload')} className="text-xs" />
        {logo.data?.dataUri && <Button onClick={() => api.clearLogo(instanceId).then(() => logo.reload())}>{t('settings.remove')}</Button>}
      </>}
      <span className="text-xs text-hud-muted">{t('settings.logoHint')}</span>
      {err && <span className="text-xs text-hud-danger" role="alert">{t('settings.logoError')}</span>}
    </div>
  );
}

/** Zones de la bibliothèque : hauteur naturelle, sans défilement propre (seule la fenêtre défile). */
const PANEL = 'shrink-0 [&>div]:overflow-visible';

/** Bibliothèque : modèles configurés + modèles prédéfinis ; génération avec choix de période. */
export default function Library({ instanceId, templates, lang, onEdit, onNew, onGenerated, reload }: {
  instanceId: string; templates: Template[]; lang: Lang; onEdit: (t: Template | null, seed?: TemplateInput) => void; onNew: () => void; onGenerated: (archiveId: string) => void; reload: () => void;
}) {
  const { t } = useTranslation('mod:report-builder');
  const canWrite = useAuthRole(['admin', 'operator']);
  const presets = useLoad(instanceId, api.presets);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null);

  const run = async (templateId: string, { deliver, ...p }: { periodDays?: number; from?: string; to?: string; includeAi: boolean; deliver?: boolean }) => {
    setBusy(true); setMsg(null);
    try {
      const delivery = deliver ? templates.find((x) => x.id === templateId)?.delivery ?? null : null;
      const r = await api.generate(instanceId, templateId, { ...p, lang, ...(delivery ? { delivery } : {}) });
      if (r.deliveries?.some((d) => !d.ok)) setMsg({ kind: 'error', text: t('library.deliveryPartial') });
      else if (r.deliveries?.length) setMsg({ kind: 'ok', text: t('library.deliveryOk', { count: r.deliveries.length }) });
      setOpen(null); onGenerated(r.id); } catch { setMsg({ kind: 'error', text: t('library.generateError') }); } finally { setBusy(false); }
  };
  const runPreset = async (p: Preset, opts: { periodDays?: number; from?: string; to?: string; includeAi: boolean; deliver?: boolean }) => {
    setBusy(true); setMsg(null);
    try { const tpl = templates.find((x) => x.name.en === p.name.en) ?? await api.clonePreset(instanceId, p.presetId); reload(); await run(tpl.id, opts); } catch { setMsg({ kind: 'error', text: t('library.generateError') }); setBusy(false); }
  };
  const toggleFav = async (tpl: Template) => { const { id, updatedAt, ...rest } = tpl; void updatedAt; await api.saveTemplate(instanceId, { ...rest, favorite: !tpl.favorite }, id).catch(() => undefined); reload(); };
  const remove = async (tpl: Template) => { if (window.confirm(t('library.confirmDelete'))) { await api.deleteTemplate(instanceId, tpl.id).catch(() => undefined); reload(); } };
  const usesAi = (x: { sections: { type: string; config: { ai?: boolean } }[] }) => x.sections.some((s) => s.type === 'executive-summary' && s.config.ai);

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-auto">
      {msg && <p className={msg.kind === 'error' ? 'text-hud-danger' : 'text-hud-ok'} role="alert">{msg.text}</p>}
      <HudPanel title={t('library.templates')} collapsible className={PANEL} actions={canWrite && <Button variant="primary" onClick={onNew}>{t('library.new')}</Button>}>
        {!templates.length && <p className="text-sm text-hud-muted" data-testid="rb-no-templates">{t('library.empty')}</p>}
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {templates.map((x) => (
            <div key={x.id} className="rounded-md border border-hud-border bg-hud-surface p-3" data-testid="rb-template-card">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1"><h3 className="truncate text-sm font-medium text-hud-primary">{bi(x.name, lang)}</h3><p className="text-xs text-hud-muted">{t(`categories.${x.category}`)}</p></div>
                {canWrite && <button type="button" onClick={() => toggleFav(x)} aria-pressed={x.favorite} aria-label={t('library.favorite')} className={x.favorite ? 'text-hud-warn' : 'text-hud-muted hover:text-hud-text'}>★</button>}
              </div>
              {x.description && <p className="mt-1 text-xs text-hud-muted">{x.description}</p>}
              {x.schedule.enabled && <p className="mt-1 text-xs text-hud-accent">{t('library.scheduled', { frequency: t(`builder.frequency.${x.schedule.frequency}`), hour: x.schedule.hour })}</p>}
              <div className="mt-2 flex flex-wrap gap-1">
                {canWrite && <Button variant="primary" onClick={() => setOpen(open === x.id ? null : x.id)}>{t('library.generate')}</Button>}
                {canWrite && <Button onClick={() => onEdit(x)}>{t('library.edit')}</Button>}
                {canWrite && <Button onClick={() => remove(x)}>{t('library.delete')}</Button>}
              </div>
              {open === x.id && <GenerateForm busy={busy} hasDelivery={!!x.delivery} defaultAi={usesAi(x)} onGenerate={(p) => run(x.id, p)} onCancel={() => setOpen(null)} />}
            </div>
          ))}
        </div>
      </HudPanel>

      <HudPanel title={t('library.presets')} collapsible defaultOpen={false} className={PANEL}>
        <div className="grid gap-3 sm:grid-cols-2">
          {(presets.data ?? []).map((p) => (
            <div key={p.presetId} className="rounded-md border border-dashed border-hud-border p-3" data-testid="rb-preset-card">
              <h3 className="text-sm font-medium text-hud-primary">{bi(p.name, lang)}</h3>
              <p className="text-xs text-hud-muted">{t(`categories.${p.category}`)} — {p.description}</p>
              {canWrite && <div className="mt-2 flex flex-wrap gap-1">
                <Button variant="primary" onClick={() => setOpen(open === p.presetId ? null : p.presetId)}>{t('library.generate')}</Button>
                <Button onClick={() => { const { presetId, ...seed } = p; void presetId; onEdit(null, seed); }}>{t('library.customize')}</Button>
              </div>}
              {open === p.presetId && <GenerateForm busy={busy} hasDelivery={false} defaultAi={usesAi(p)} onGenerate={(o) => runPreset(p, o)} onCancel={() => setOpen(null)} />}
            </div>
          ))}
        </div>
      </HudPanel>

      <HudPanel title={t('settings.title')} collapsible defaultOpen={false} className={PANEL}><Logo instanceId={instanceId} canEdit={canWrite} /></HudPanel>
    </div>
  );
}
