import { Button, IconButton, inputClass, tm } from '@ologicos/sdk';
import type { InstanceMap, LinkableModule, ModuleField, Recipe, RecipeDoc, Value } from '../api';
import { Alert, Check, useT } from '../common';
import { VarInput } from './inputs';
import { guessMap, missingFields, type Variable } from './model';

export function InstanceStep({ doc, module, onChange, vars }: { doc: RecipeDoc; module: LinkableModule | undefined; onChange: (r: Recipe) => void; vars: Variable[] }) {
  const { t } = useT();
  const r = doc.recipe; const map = r.instanceMap ?? {};
  const setMap = (m: InstanceMap) => onChange({ ...r, instanceMap: Object.keys(m).length ? m : undefined });
  const put = (k: string, v: Value | undefined) => { const m = { ...map }; if (v === undefined) delete m[k]; else m[k] = v; setMap(m); };
  if (!doc.moduleId) return <p className="text-sm text-hud-muted">{t('editor.instanceNoModule')}</p>;
  if (module?.singleton) return <p className="text-sm text-hud-muted">{t('editor.instanceSingleton')}</p>;
  const fields = module?.fields ?? [];
  const shown = fields.filter((f) => f.key in map || f.required);
  const extra = Object.keys(map).filter((k) => !fields.some((f) => f.key === k));
  const label = (f: ModuleField) => tm(doc.moduleId!, f.label ?? undefined, f.key);
  const missing = missingFields(module, map).filter((f) => !(f.secret && r.draft));
  const overrides = (['native', 'windows'] as const).filter((m) => r[m]?.instanceMap);
  // Un secret généré n'a le droit d'aller que dans un champ secret : il n'est pas proposé ailleurs.
  const allowed = (f?: ModuleField) => (f && !f.secret ? vars.filter((v) => !v.value.startsWith('{{secret.')) : vars);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-hud-muted">{t('editor.instanceHint')}</p>
      {!module && <Alert tone="warn">{t('editor.instanceModuleMissing')}</Alert>}
      {fields.length > 0 && Object.keys(map).length === 0 && <Button variant="primary" className="self-start" onClick={() => setMap(guessMap(fields, r))}>{t('editor.guess')}</Button>}
      {shown.map((f) => (
        <div key={f.key} data-testid={`map-${f.key}`} className="grid items-start gap-2 sm:grid-cols-[14rem_1fr_auto]">
          <span className="pt-1.5 text-sm">{label(f)}{f.required && <span className="text-hud-danger" aria-hidden="true"> *</span>}{f.secret && ' 🔒'}</span>
          {f.type === 'boolean'
            ? <select aria-label={label(f)} className={inputClass} value={String(map[f.key] ?? '')} onChange={(e) => put(f.key, e.target.value === '' ? undefined : e.target.value === 'true')}><option value="">—</option><option value="true">{t('yes')}</option><option value="false">{t('no')}</option></select>
            : <VarInput label={label(f)} value={String(map[f.key] ?? '')} vars={allowed(f)} onChange={(v) => put(f.key, v === '' ? undefined : f.type === 'number' && /^-?\d+$/.test(v) ? Number(v) : v)} />}
          {f.required ? <span /> : <IconButton icon="trash" label={t('editor.removeItem', { item: label(f) })} onClick={() => put(f.key, undefined)} />}
        </div>
      ))}
      {extra.map((k) => (
        <div key={k} className="grid items-start gap-2 sm:grid-cols-[14rem_1fr_auto]"><span className="pt-1.5 font-mono text-xs">{k}</span><VarInput label={k} value={String(map[k])} vars={vars} onChange={(v) => put(k, v)} /><IconButton icon="trash" label={t('editor.removeItem', { item: k })} onClick={() => put(k, undefined)} /></div>
      ))}
      {fields.length > shown.length && (
        <select aria-label={t('editor.addField')} className={`${inputClass} !w-auto self-start`} value="" onChange={(e) => { const f = fields.find((x) => x.key === e.target.value); if (f) put(f.key, (typeof f.default === 'object' ? '' : f.default as Value) ?? ''); }}>
          <option value="">{t('editor.addField')}</option>{fields.filter((f) => !shown.includes(f)).map((f) => <option key={f.key} value={f.key}>{label(f)}</option>)}
        </select>
      )}
      {missing.length > 0 && Object.keys(map).length > 0 && <Alert tone="warn">{t('editor.missingFields', { list: missing.map(label).join(', ') })}</Alert>}
      <Check label={t('editor.draftInstance')} hint={t('editor.draftInstanceHint')} checked={r.draft === true} onChange={(v) => onChange({ ...r, draft: v || undefined })} />
      {overrides.length > 0 && <p className="text-xs text-hud-muted">{t('editor.overrides', { list: overrides.map((m) => t(`method.${m}`)).join(', ') })}</p>}
    </div>
  );
}
