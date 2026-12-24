// Onglet « Spécialistes » : liste dynamique (défauts intégrés réinitialisables + spécialistes personnalisés), édition complète.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, Button, Icon, inputClass, useIsPocket } from '@ologicos/sdk';
import { api, type RecipeInfo, type Specialist, type SpecialistModel } from '../api';
import { ChipPicker } from './ChipPicker';
import { registerSpecialistNames, specialistLabel } from '../specialistNames';

const ICONS = ['layers', 'globe', 'server', 'database', 'activity', 'home', 'shield', 'cpu', 'cloud', 'wrench', 'bell', 'folder'];
const SLUG = /^[a-z0-9][a-z0-9-]{1,31}$/;
const validUrl = (v: string) => { try { const u = new URL(v.trim()); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password; } catch { return false; } };

interface Draft {
  id: string; isNew: boolean; builtin: boolean; customized: boolean; icon: string; nameFr: string; nameEn: string; enabled: boolean; prompt: string; defaultPrompt: string | null;
  categories: string[]; moduleIds: string[]; toolNames: string[]; recipeIds: string[];
  ownModel: boolean; provider: SpecialistModel['providerType']; baseUrl: string; apiKey: string; hasKey: boolean; modelName: string; temperature: string;
}
const toDraft = (s: Specialist): Draft => ({
  id: s.id, isNew: false, builtin: s.builtin, customized: !!s.customized, icon: s.icon, nameFr: s.name?.fr ?? '', nameEn: s.name?.en ?? '', enabled: s.enabled, prompt: s.prompt ?? '', defaultPrompt: s.defaultPrompt ?? null,
  categories: s.categories ?? [], moduleIds: s.moduleIds ?? [], toolNames: s.toolNames ?? [], recipeIds: s.recipeIds ?? [],
  ownModel: !!s.model && s.model.sameAsMain === false, provider: s.model?.providerType ?? 'ollama', baseUrl: s.model?.baseUrl ?? '', apiKey: '', hasKey: !!s.model?.apiKey, modelName: s.model?.modelName ?? '', temperature: String(s.model?.temperature ?? 0.2),
});
const blank = (): Draft => ({
  id: '', isNew: true, builtin: false, customized: true, icon: 'layers', nameFr: '', nameEn: '', enabled: true, prompt: '', defaultPrompt: null, categories: [], moduleIds: [], toolNames: [], recipeIds: [],
  ownModel: false, provider: 'ollama', baseUrl: '', apiKey: '', hasKey: false, modelName: '', temperature: '0.2',
});

export function SpecialistsTab({ onChanged }: { onChanged: () => void }) {
  const { t, i18n } = useTranslation('mod:ologicos-copilot');
  const pocket = useIsPocket();
  const [list, setList] = useState<Specialist[]>([]);
  const [max, setMax] = useState(20);
  const [d, setD] = useState<Draft | null>(null);
  const [toolNames, setToolNames] = useState<string[]>([]);
  const [moduleIds, setModuleIds] = useState<string[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [recipes, setRecipes] = useState<RecipeInfo[]>([]);
  const [modCat, setModCat] = useState<Record<string, string | null>>({});
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [errCode, setErrCode] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'delete' | 'reset' | 'resetAll' | null>(null);

  const changed = useRef(onChanged);
  changed.current = onChanged;
  const reload = useCallback(async (keep?: string) => {
    const r = await api.specialists().catch(() => null);
    if (!r) return;
    registerSpecialistNames(r.specialists); setList(r.specialists); setMax(r.max); changed.current();
    const cur = r.specialists.find((s) => s.id === keep) ?? r.specialists[0];
    setD(cur ? toDraft(cur) : null);
  }, []);
  useEffect(() => {
    void reload();
    void api.tools().then((r) => { setToolNames((r.tools ?? []).map((x) => x.name)); setModuleIds((r.modules ?? []).filter((m) => m.id !== 'core').map((m) => m.id)); }).catch(() => {});
    void api.scopeCatalog().then((r) => { setRecipes(r.recipes ?? []); setCategories(r.categories ?? []); setModCat(Object.fromEntries((r.modules ?? []).map((m) => [m.id, m.category]))); }).catch(() => {});
  }, [reload]);

  const lang = i18n.language;
  const toolHint = useMemo(() => new Map(toolNames.map((n) => [n, n])), [toolNames]);
  const moduleOpts = useMemo(() => moduleIds.map((m) => ({ value: m, hint: modCat[m] ?? undefined })), [moduleIds, modCat]);
  const catOpts = useMemo(() => categories.map((c) => ({ value: c, hint: moduleIds.filter((m) => modCat[m] === c).join(', ') })), [categories, moduleIds, modCat]);
  const toolOpts = useMemo(() => [...toolHint.keys()].map((n) => ({ value: n })), [toolHint]);
  const recipeOpts = useMemo(() => recipes.map((r) => ({ value: r.id, hint: r.description })), [recipes]);
  const picked = useMemo(() => (d ? d.recipeIds.map((id) => recipes.find((r) => r.id === id) ?? { id, moduleId: null, category: null, builtin: false, description: '', triggers: [], tools: [], steps: [], missing: true }) : []), [d, recipes]);
  const patch = (p: Partial<Draft>) => { setD((cur) => (cur ? { ...cur, ...p } : cur)); setState('idle'); setConfirm(null); };
  const bad = useMemo(() => (d ? {
    id: d.isNew && !SLUG.test(d.id.trim()), name: !d.builtin && !d.nameFr.trim() && !d.nameEn.trim(), prompt: !d.builtin && !d.prompt.trim(),
    url: d.ownModel && !validUrl(d.baseUrl), model: d.ownModel && !d.modelName.trim(), temp: d.ownModel && !(Number(d.temperature) >= 0 && Number(d.temperature) <= 1),
  } : null), [d]);
  const invalid = !!bad && Object.values(bad).some(Boolean);

  const save = async () => {
    if (!d || invalid) return;
    setState('saving');
    const name = d.nameFr.trim() || d.nameEn.trim() ? { fr: d.nameFr.trim() || d.nameEn.trim(), en: d.nameEn.trim() || d.nameFr.trim() } : null;
    try {
      const id = d.id.trim();
      await api.saveSpecialist(id, {
        name, icon: d.icon, enabled: d.enabled, prompt: d.prompt, categories: d.categories, moduleIds: d.moduleIds, toolNames: d.toolNames, recipeIds: d.recipeIds,
        model: d.ownModel ? { sameAsMain: false, providerType: d.provider, baseUrl: d.baseUrl.trim(), modelName: d.modelName.trim(), temperature: Number(d.temperature), ...(d.apiKey ? { apiKey: d.apiKey } : {}) } : null,
      });
      await reload(id); setState('saved');
    } catch (e) { setErrCode(e instanceof ApiError ? e.message : 'error'); setState('error'); }
  };
  const act = async (kind: 'delete' | 'reset' | 'resetAll') => {
    if (confirm !== kind) { setConfirm(kind); return; }
    try {
      if (kind === 'delete' && d) { await api.deleteSpecialist(d.id); await reload(); }
      else if (kind === 'reset' && d) { await api.resetSpecialist(d.id); await reload(d.id); }
      else { await api.resetSpecialists(); await reload(d?.id); }
      setConfirm(null); setState('saved');
    } catch (e) { setConfirm(null); setErrCode(e instanceof ApiError ? e.message : 'error'); setState('error'); }
  };

  const field = (key: string, child: React.ReactNode, err?: string | false) => (
    <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t(key)}</span>{child}{err && <span className="text-xs text-hud-danger">{err}</span>}</label>
  );

  return (
    <div className={`flex min-h-0 flex-1 ${pocket ? 'flex-col' : ''}`} data-testid="specialists-tab">
      <div className={`flex shrink-0 flex-col gap-1 overflow-y-auto border-hud-border p-2 ${pocket ? 'max-h-40 w-full border-b' : 'w-56 border-r'}`} role="listbox" aria-label={t('workflow.specialists.list')}>
        {list.map((s) => (
          <button key={s.id} type="button" role="option" aria-selected={d?.id === s.id && !d.isNew} data-testid={`spec-item-${s.id}`} onClick={() => { setD(toDraft(s)); setState('idle'); setConfirm(null); }}
            className={`flex items-center gap-2 rounded-md border px-2 py-1 text-left text-xs ${d?.id === s.id && !d.isNew ? 'border-hud-accent bg-hud-surface' : 'border-hud-border hover:border-hud-accent'} ${s.enabled ? '' : 'opacity-50'}`}>
            <Icon name={s.icon} size={13} /><span className="flex-1 truncate">{specialistLabel(s, lang)}</span>
            <span className="text-[10px] text-hud-muted">{s.builtin ? t('workflow.specialists.builtin') : t('workflow.specialists.custom')}</span>
          </button>
        ))}
        <Button type="button" disabled={list.length >= max} onClick={() => { setD(blank()); setState('idle'); setConfirm(null); }} data-testid="spec-add">{t('workflow.specialists.add')}</Button>
        <Button type="button" onClick={() => void act('resetAll')}>{confirm === 'resetAll' ? t('workflow.specialists.confirmResetAll') : t('workflow.specialists.resetAll')}</Button>
      </div>
      {d && bad ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-4" data-testid="spec-editor">
          <p className="text-xs text-hud-muted">{t('workflow.specialists.help')}</p>
          {d.isNew && field('workflow.specialists.id', <input className={inputClass} value={d.id} maxLength={32} aria-invalid={bad.id} placeholder="backups" onChange={(e) => patch({ id: e.target.value })} />, bad.id && t('workflow.specialists.idFormat'))}
          <div className={`grid gap-3 ${pocket ? 'grid-cols-1' : 'grid-cols-2'}`}>
            {field('workflow.specialists.nameFr', <input className={inputClass} value={d.nameFr} maxLength={60} placeholder={d.builtin ? t(`specialists.${d.id}.name`, { lng: 'fr', defaultValue: '' }) : ''} aria-invalid={bad.name} onChange={(e) => patch({ nameFr: e.target.value })} />, bad.name && t('settings.required'))}
            {field('workflow.specialists.nameEn', <input className={inputClass} value={d.nameEn} maxLength={60} placeholder={d.builtin ? t(`specialists.${d.id}.name`, { lng: 'en', defaultValue: '' }) : ''} onChange={(e) => patch({ nameEn: e.target.value })} />)}
          </div>
          <div className={`grid gap-3 ${pocket ? 'grid-cols-1' : 'grid-cols-2'}`}>
            {field('workflow.specialists.icon', <select className={inputClass} value={d.icon} onChange={(e) => patch({ icon: e.target.value })}>{ICONS.map((i) => <option key={i} value={i}>{i}</option>)}</select>)}
            <label className="flex items-end gap-2 pb-2 text-sm"><input type="checkbox" checked={d.enabled} disabled={d.id === 'general'} onChange={(e) => patch({ enabled: e.target.checked })} />{t('workflow.specialists.enabled')}</label>
          </div>
          <div className="flex flex-col gap-1 text-sm">
            <div className="flex items-center justify-between"><span className="hud-label">{t('workflow.specialists.prompt')}</span>
              {d.defaultPrompt && <Button type="button" disabled={d.prompt === d.defaultPrompt} onClick={() => patch({ prompt: d.defaultPrompt ?? '' })}>{t('workflow.specialists.promptDefault')}</Button>}</div>
            <textarea className={inputClass} rows={9} maxLength={4000} value={d.prompt} aria-label={t('workflow.specialists.prompt')} aria-invalid={bad.prompt} onChange={(e) => patch({ prompt: e.target.value })} />
            {bad.prompt && <span className="text-xs text-hud-danger">{t('settings.required')}</span>}
            <span className="text-xs text-hud-muted">{t('workflow.specialists.promptHelp')}</span>
          </div>
          <fieldset className="grid gap-3 rounded-md border border-hud-border p-3">
            <legend className="hud-label px-1">{t('workflow.specialists.scope')}</legend>
            <p className="text-xs text-hud-muted">{t('workflow.specialists.scopeHelp')}</p>
            <ChipPicker testId="spec-modules" label={t('workflow.specialists.moduleIds')} help={t('workflow.specialists.moduleIdsHelp')} value={d.moduleIds} options={moduleOpts} onChange={(v) => patch({ moduleIds: v })} />
            <ChipPicker testId="spec-categories" label={t('workflow.specialists.categories')} help={t('workflow.specialists.categoriesHelp')} value={d.categories} options={catOpts} onChange={(v) => patch({ categories: v })} />
            <ChipPicker testId="spec-tools" label={t('workflow.specialists.toolNames')} help={t('workflow.specialists.toolNamesHelp')} value={d.toolNames} options={toolOpts} onChange={(v) => patch({ toolNames: v })} />
            <ChipPicker testId="spec-recipes" label={t('workflow.specialists.recipeIds')} help={t('workflow.specialists.recipeIdsHelp')} value={d.recipeIds} options={recipeOpts} onChange={(v) => patch({ recipeIds: v })} />
            {picked.length > 0 && (
              <div className="grid gap-2" data-testid="spec-recipe-details">
                {picked.map((r) => (
                  <details key={r.id} className="rounded-md border border-hud-border p-2 text-xs" data-testid={`spec-recipe-${r.id}`}>
                    <summary className="cursor-pointer text-hud-primary">{r.id}{'missing' in r ? <span className="ml-2 text-hud-warn">{t('workflow.specialists.recipe.missing')}</span> : <span className="ml-2 text-hud-muted">{r.description}</span>}</summary>
                    {!('missing' in r) && (
                      <dl className="mt-2 grid gap-1">
                        <div><dt className="hud-label inline">{t('workflow.specialists.recipe.source')} </dt><dd className="inline">{r.builtin ? t('workflow.specialists.recipe.builtin') : [r.moduleId, r.category].filter(Boolean).join(' · ') || '—'}</dd></div>
                        {r.triggers.length > 0 && <div><dt className="hud-label">{t('workflow.specialists.recipe.triggers')}</dt><dd className="flex flex-wrap gap-1">{r.triggers.map((x) => <span key={x} className="rounded-full border border-hud-border px-2 py-0.5">{x}</span>)}</dd></div>}
                        {r.tools.length > 0 && <div><dt className="hud-label">{t('workflow.specialists.recipe.tools', { count: r.tools.length })}</dt><dd className="flex flex-wrap gap-1">{r.tools.map((x) => <span key={x} className="rounded-full border border-hud-border px-2 py-0.5 font-mono">{x}</span>)}</dd></div>}
                        {r.steps.length > 0 && <div><dt className="hud-label">{t('workflow.specialists.recipe.steps', { count: r.steps.length })}</dt><dd><ol className="list-decimal pl-5">{r.steps.map((x, i) => <li key={i}>{x}</li>)}</ol></dd></div>}
                      </dl>
                    )}
                  </details>
                ))}
              </div>
            )}
          </fieldset>
          <fieldset className="grid gap-3 rounded-md border border-hud-border p-3">
            <legend className="hud-label px-1">{t('workflow.specialists.model')}</legend>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!d.ownModel} onChange={(e) => patch({ ownModel: !e.target.checked })} />{t('workflow.specialists.sameAsMain')}</label>
            {d.ownModel && (
              <>
                {field('workflow.router.provider', <select className={inputClass} value={d.provider} onChange={(e) => patch({ provider: e.target.value as Draft['provider'] })}>{(['ollama', 'openai-compatible', 'anthropic'] as const).map((p) => <option key={p} value={p}>{t(`settings.providers.${p}`)}</option>)}</select>)}
                {field('workflow.router.baseUrl', <input className={inputClass} value={d.baseUrl} aria-invalid={bad.url} onChange={(e) => patch({ baseUrl: e.target.value })} />, bad.url && t('settings.urlFormat'))}
                {field('workflow.router.apiKey', <input className={inputClass} type="password" autoComplete="off" value={d.apiKey} placeholder={d.hasKey ? t('settings.secretUnchanged') : t('settings.optional')} onChange={(e) => patch({ apiKey: e.target.value })} />)}
                {field('workflow.router.modelName', <input className={inputClass} value={d.modelName} aria-invalid={bad.model} onChange={(e) => patch({ modelName: e.target.value })} />, bad.model && t('settings.required'))}
                {field('workflow.specialists.temperature', <input className={inputClass} type="number" step={0.1} value={d.temperature} aria-invalid={bad.temp} onChange={(e) => patch({ temperature: e.target.value })} />, bad.temp && t('settings.range', { min: 0, max: 1 }))}
              </>
            )}
          </fieldset>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" variant="primary" disabled={invalid || state === 'saving'} onClick={() => void save()}>{t('workflow.specialists.save')}</Button>
            {d.builtin && !d.isNew && <Button type="button" disabled={!d.customized} onClick={() => void act('reset')}>{confirm === 'reset' ? t('workflow.specialists.confirmReset') : t('workflow.specialists.reset')}</Button>}
            {!d.builtin && !d.isNew && <Button type="button" onClick={() => void act('delete')}>{confirm === 'delete' ? t('workflow.specialists.confirmDelete') : t('workflow.specialists.delete')}</Button>}
            {state === 'saved' && <span role="status" className="text-xs text-hud-ok">{t('workflow.saved')}</span>}
            {state === 'error' && <span role="alert" className="text-xs text-hud-danger">{t(`workflow.errors.${errCode}`, { defaultValue: t('workflow.errors.error') })}</span>}
          </div>
        </div>
      ) : <p className="p-4 text-sm text-hud-muted">{t('workflow.specialists.empty')}</p>}
    </div>
  );
}
