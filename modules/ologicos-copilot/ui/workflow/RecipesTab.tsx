// Onglet « Recettes » : recettes personnalisées de l'administrateur (globales au module, jamais persistantes d'un tour à l'autre).
// Les recettes intégrées et celles des modules sont listées en lecture seule ; « Dupliquer » en crée une copie personnalisée.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, Button, inputClass, useIsPocket } from '@ologicos/sdk';
import { api, type RecipeInfo } from '../api';
import { ChipPicker } from './ChipPicker';

const SLUG = /^[a-z0-9][a-z0-9-]{1,39}$/;
const PREFIX = 'custom.';
const MAX_STEPS = 20;

interface Draft {
  slug: string; isNew: boolean; readOnly: boolean; source: string | null; enabled: boolean;
  description: string; triggers: string[]; tools: string[]; steps: string[];
}
const toDraft = (r: RecipeInfo): Draft => ({
  slug: r.custom ? r.id.slice(PREFIX.length) : r.id, isNew: false, readOnly: !r.custom, source: r.custom ? null : r.id, enabled: r.enabled !== false,
  description: r.description, triggers: r.triggers, tools: r.tools, steps: r.steps.length ? r.steps : [''],
});
const blank = (): Draft => ({ slug: '', isNew: true, readOnly: false, source: null, enabled: true, description: '', triggers: [], tools: [], steps: [''] });
/** Copie personnalisée d'une recette en lecture seule : identifiant dérivé (`custom.` retiré, séparateurs → `-`), toujours conforme au format. */
const duplicateOf = (r: RecipeInfo): Draft => {
  const base = r.id.replace(/^custom\./, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 34) || 'recipe';
  return { ...toDraft(r), slug: `${base}-copy`, isNew: true, readOnly: false, source: null, enabled: true };
};

export function RecipesTab() {
  const { t } = useTranslation('mod:ologicos-copilot');
  const pocket = useIsPocket();
  const [recipes, setRecipes] = useState<RecipeInfo[]>([]);
  const [toolNames, setToolNames] = useState<string[]>([]);
  const [d, setD] = useState<Draft | null>(null);
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [errCode, setErrCode] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const reload = useCallback(async (keep?: string) => {
    const r = await api.scopeCatalog().catch(() => null);
    if (!r) return;
    setRecipes(r.recipes ?? []);
    const cur = (r.recipes ?? []).find((x) => x.id === keep) ?? (r.recipes ?? [])[0];
    setD(cur ? toDraft(cur) : null);
  }, []);
  useEffect(() => {
    void reload();
    void api.tools().then((r) => setToolNames((r.tools ?? []).map((x) => x.name))).catch(() => {});
  }, [reload]);

  const toolOpts = useMemo(() => toolNames.map((n) => ({ value: n })), [toolNames]);
  const customCount = recipes.filter((r) => r.custom).length;
  const patch = (p: Partial<Draft>) => { setD((cur) => (cur ? { ...cur, ...p } : cur)); setState('idle'); setConfirmDelete(false); };
  const setStep = (i: number, v: string) => d && patch({ steps: d.steps.map((s, k) => (k === i ? v : s)) });
  const moveStep = (i: number, by: -1 | 1) => {
    if (!d || i + by < 0 || i + by >= d.steps.length) return;
    const next = [...d.steps]; [next[i], next[i + by]] = [next[i + by], next[i]]; patch({ steps: next });
  };
  const cleanSteps = d ? d.steps.map((s) => s.trim()).filter(Boolean) : [];
  const bad = d ? { slug: d.isNew && !SLUG.test(d.slug.trim()), steps: cleanSteps.length === 0 } : null;
  const invalid = !!bad && (bad.slug || bad.steps);
  const keyOf = (slug: string) => `${PREFIX}${slug}`;

  const save = async () => {
    if (!d || d.readOnly || invalid) return;
    setState('saving');
    const slug = d.slug.trim();
    try {
      await api.saveCustomRecipe(slug, { description: d.description.trim(), triggers: d.triggers, tools: d.tools, steps: cleanSteps, enabled: d.enabled });
      await reload(keyOf(slug)); setState('saved');
    } catch (e) { setErrCode(e instanceof ApiError ? e.message : 'error'); setState('error'); }
  };
  const remove = async () => {
    if (!d || d.readOnly || d.isNew) return;
    if (!confirmDelete) { setConfirmDelete(true); return; }
    try { await api.deleteCustomRecipe(d.slug); setConfirmDelete(false); await reload(); setState('saved'); }
    catch (e) { setConfirmDelete(false); setErrCode(e instanceof ApiError ? e.message : 'error'); setState('error'); }
  };

  const sourceLabel = (r: RecipeInfo) => (r.custom ? t('workflow.recipes.custom') : r.builtin ? t('workflow.recipes.builtin') : r.moduleId ?? t('workflow.recipes.module'));
  const field = (key: string, child: React.ReactNode, err?: string | false) => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(key)}</span>{child}{err && <span className="text-xs text-hud-danger">{err}</span>}</label>
  );

  return (
    <div className={`flex min-h-0 flex-1 ${pocket ? 'flex-col' : ''}`} data-testid="recipes-tab">
      <div className={`flex shrink-0 flex-col gap-1 overflow-y-auto border-hud-border p-2 ${pocket ? 'max-h-40 w-full border-b' : 'w-64 border-r'}`} role="listbox" aria-label={t('workflow.recipes.list')}>
        {recipes.map((r) => {
          const sel = !!d && !d.isNew && (d.readOnly ? d.source === r.id : keyOf(d.slug) === r.id);
          return (
            <button key={r.id} type="button" role="option" aria-selected={sel} data-testid={`recipe-item-${r.id}`} onClick={() => { setD(toDraft(r)); setState('idle'); setConfirmDelete(false); }}
              className={`flex items-center gap-2 rounded-md border px-2 py-1 text-left text-xs ${sel ? 'border-hud-accent bg-hud-surface' : 'border-hud-border hover:border-hud-accent'} ${r.enabled === false ? 'opacity-50' : ''}`}>
              <span className="flex-1 truncate font-mono">{r.id}</span>
              <span className="text-[10px] text-hud-muted">{sourceLabel(r)}</span>
            </button>
          );
        })}
        <Button type="button" disabled={customCount >= 30} onClick={() => { setD(blank()); setState('idle'); setConfirmDelete(false); }} data-testid="recipe-add">{t('workflow.recipes.add')}</Button>
      </div>
      {d && bad ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-4" data-testid="recipe-editor">
          <p className="text-xs text-hud-muted">{d.readOnly ? t('workflow.recipes.readOnlyHelp') : t('workflow.recipes.help')}</p>
          {d.isNew
            ? field('workflow.recipes.id', <div className="flex items-center gap-1"><span className="font-mono text-sm text-hud-muted">{PREFIX}</span><input className={`${inputClass} flex-1`} value={d.slug} maxLength={40} aria-invalid={bad.slug} placeholder="backup-check" onChange={(e) => patch({ slug: e.target.value })} /></div>, bad.slug && t('workflow.recipes.idFormat'))
            : <div className="text-sm"><span className="hud-label">{t('workflow.recipes.id')} </span><span className="font-mono">{d.readOnly ? d.source : keyOf(d.slug)}</span></div>}
          {field('workflow.recipes.description', <input className={inputClass} value={d.description} maxLength={240} disabled={d.readOnly} onChange={(e) => patch({ description: e.target.value })} />)}
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={d.enabled} disabled={d.readOnly} onChange={(e) => patch({ enabled: e.target.checked })} />{t('workflow.recipes.enabled')}</label>
          {d.readOnly ? (
            <dl className="grid gap-2 text-xs" data-testid="recipe-readonly">
              <div><dt className="hud-label">{t('workflow.recipes.triggers')}</dt><dd className="flex flex-wrap gap-1">{d.triggers.map((x) => <span key={x} className="rounded-full border border-hud-border px-2 py-0.5">{x}</span>)}</dd></div>
              <div><dt className="hud-label">{t('workflow.recipes.tools')}</dt><dd className="flex flex-wrap gap-1">{d.tools.map((x) => <span key={x} className="rounded-full border border-hud-border px-2 py-0.5 font-mono">{x}</span>)}</dd></div>
              <div><dt className="hud-label">{t('workflow.recipes.steps')}</dt><dd><ol className="list-decimal pl-5">{d.steps.filter(Boolean).map((x, i) => <li key={i}>{x}</li>)}</ol></dd></div>
            </dl>
          ) : (
            <>
              <ChipPicker testId="recipe-triggers" label={t('workflow.recipes.triggers')} help={t('workflow.recipes.triggersHelp')} value={d.triggers} options={[]} allowCustom max={20} onChange={(v) => patch({ triggers: v.map((x) => x.toLowerCase().slice(0, 80)) })} />
              <ChipPicker testId="recipe-tools" label={t('workflow.recipes.tools')} help={t('workflow.recipes.toolsHelp')} value={d.tools} options={toolOpts} max={30} onChange={(v) => patch({ tools: v })} />
              <fieldset className="grid gap-2 rounded-md border border-hud-border p-3" data-testid="recipe-steps">
                <legend className="hud-label px-1">{t('workflow.recipes.steps')}</legend>
                <p className="text-xs text-hud-muted">{t('workflow.recipes.stepsHelp')}</p>
                {d.steps.map((s, i) => (
                  <div key={i} className="flex items-start gap-2">
                    <span className="w-5 pt-2 text-right text-xs text-hud-muted">{i + 1}.</span>
                    <textarea className={`${inputClass} flex-1`} rows={2} maxLength={300} value={s} aria-label={t('workflow.recipes.stepN', { n: i + 1 })} onChange={(e) => setStep(i, e.target.value)} />
                    <div className="flex flex-col gap-1">
                      <Button type="button" disabled={i === 0} onClick={() => moveStep(i, -1)} aria-label={t('workflow.recipes.moveUp')}>{t('workflow.recipes.up')}</Button>
                      <Button type="button" disabled={i === d.steps.length - 1} onClick={() => moveStep(i, 1)} aria-label={t('workflow.recipes.moveDown')}>{t('workflow.recipes.down')}</Button>
                      <Button type="button" disabled={d.steps.length <= 1} onClick={() => patch({ steps: d.steps.filter((_, k) => k !== i) })} aria-label={t('workflow.recipes.removeStep')}>{t('workflow.recipes.remove')}</Button>
                    </div>
                  </div>
                ))}
                {bad.steps && <span className="text-xs text-hud-danger">{t('workflow.recipes.stepsRequired')}</span>}
                <div><Button type="button" disabled={d.steps.length >= MAX_STEPS} onClick={() => patch({ steps: [...d.steps, ''] })} data-testid="recipe-add-step">{t('workflow.recipes.addStep')}</Button></div>
                <span className="text-xs text-hud-muted">{t('workflow.recipes.secretHint')}</span>
              </fieldset>
            </>
          )}
          <div className="flex flex-wrap items-center gap-3">
            {d.readOnly
              ? <Button type="button" variant="primary" data-testid="recipe-duplicate" onClick={() => { const r = recipes.find((x) => x.id === d.source); if (r) { setD(duplicateOf(r)); setState('idle'); } }}>{t('workflow.recipes.duplicate')}</Button>
              : <Button type="button" variant="primary" disabled={invalid || state === 'saving'} onClick={() => void save()}>{t('workflow.recipes.save')}</Button>}
            {!d.readOnly && !d.isNew && <Button type="button" onClick={() => void remove()}>{confirmDelete ? t('workflow.recipes.confirmDelete') : t('workflow.recipes.delete')}</Button>}
            {state === 'saved' && <span role="status" className="text-xs text-hud-ok">{t('workflow.saved')}</span>}
            {state === 'error' && <span role="alert" className="text-xs text-hud-danger">{t(`workflow.errors.${errCode}`, { defaultValue: t('workflow.errors.error') })}</span>}
          </div>
        </div>
      ) : <p className="p-4 text-sm text-hud-muted">{t('workflow.recipes.empty')}</p>}
    </div>
  );
}
