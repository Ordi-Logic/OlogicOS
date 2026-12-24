import { Icon, inputClass } from '@ologicos/sdk';
import { text, type LinkableModule, type RecipeDoc, type Text } from '../api';
import { Field, useT } from '../common';
import { VarInput } from './inputs';
import { ICONS, type Variable } from './model';

const Bilingual = ({ label, value, onChange, max, area }: { label: string; value: Text; onChange: (v: Text) => void; max: number; area?: boolean }) => (
  <div className="grid gap-2 sm:grid-cols-2">
    {(['fr', 'en'] as const).map((l) => (
      <Field key={l} label={`${label} (${l.toUpperCase()})`}>
        {area ? <textarea rows={2} maxLength={max} className={inputClass} value={value[l]} onChange={(e) => onChange({ ...value, [l]: e.target.value })} /> : <input maxLength={max} className={inputClass} value={value[l]} onChange={(e) => onChange({ ...value, [l]: e.target.value })} />}
      </Field>
    ))}
  </div>
);

export function General({ doc, set, modules, categories, vars, onLink }: { doc: RecipeDoc; set: (p: Partial<RecipeDoc>) => void; modules: LinkableModule[]; categories: string[]; vars: Variable[]; onLink: (moduleId: string | null) => void }) {
  const { t, i18n } = useT();
  const r = doc.recipe;
  const recipe = (p: Partial<RecipeDoc['recipe']>) => set({ recipe: { ...r, ...p } });
  const publicVars = vars.filter((v) => !v.value.startsWith('{{secret.'));
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-hud-muted">{t('editor.oneLanguage')}</p>
      <Bilingual label={t('editor.name')} value={doc.name} max={80} onChange={(name) => set({ name })} />
      <Bilingual label={t('editor.description')} value={doc.description} max={300} area onChange={(description) => set({ description })} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('editor.category')}><select className={inputClass} value={doc.category} onChange={(e) => set({ category: e.target.value })}>{categories.map((c) => <option key={c} value={c}>{t(`category.${c}`, { defaultValue: c })}</option>)}</select></Field>
        <div className="flex flex-col gap-1"><span className="hud-label">{t('editor.icon')}</span>
          <div role="radiogroup" aria-label={t('editor.icon')} className="flex flex-wrap gap-1">
            {[...new Set([doc.icon, ...ICONS])].map((n) => <button key={n} type="button" role="radio" aria-checked={doc.icon === n} aria-label={n} title={n} onClick={() => set({ icon: n })} className={`grid h-8 w-8 place-items-center rounded border ${doc.icon === n ? 'border-hud-accent text-hud-primary' : 'border-hud-border text-hud-muted hover:text-hud-text'}`}><Icon name={n} size={16} /></button>)}
          </div>
        </div>
      </div>
      <Field label={t('editor.module')} hint={t('editor.moduleHint')}>
        <select className={inputClass} value={doc.moduleId ?? ''} onChange={(e) => onLink(e.target.value || null)}>
          <option value="">{t('editor.moduleNone')}</option>
          {doc.moduleId && !modules.some((m) => m.moduleId === doc.moduleId) && <option value={doc.moduleId}>{t('editor.moduleAbsent', { id: doc.moduleId })}</option>}
          {modules.map((m) => <option key={m.moduleId} value={m.moduleId}>{text(m.name, i18n.language)}</option>)}
        </select>
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1"><span className="hud-label">{t('editor.url')}</span><VarInput label={t('editor.url')} value={r.url ?? ''} vars={publicVars} maxLength={300} placeholder="http://{{host}}:{{param.port}}" onChange={(url) => recipe({ url: url || undefined })} /><span className="text-xs text-hud-muted">{t('editor.urlHint')}</span></div>
        <Field label={t('editor.username')} hint={t('editor.usernameHint')}><input maxLength={100} className={inputClass} value={r.username ?? ''} onChange={(e) => recipe({ username: e.target.value || undefined })} /></Field>
      </div>
      <Bilingual label={t('editor.manual')} value={r.manual ?? { fr: '', en: '' }} max={300} area onChange={(m) => recipe({ manual: m.fr || m.en ? m : undefined })} />
    </div>
  );
}
