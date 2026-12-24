import { useState } from 'react';
import { Button, IconButton, inputClass } from '@ologicos/sdk';
import type { Generated, Param, Recipe } from '../api';
import { Check, Field, useT } from '../common';
import { ListInput } from './inputs';
import { both, freeKey, KEY, renameKey } from './model';

/** Nom interne : appliqué à la sortie du champ, et reporté partout où la recette l'utilise. */
function KeyInput({ value, taken, onRename }: { value: string; taken: string[]; onRename: (k: string) => void }) {
  const { t } = useT();
  const [draft, setDraft] = useState(value);
  const bad = !KEY.test(draft) || (draft !== value && taken.includes(draft));
  return (
    <Field label={t('editor.key')} hint={bad ? t('editor.keyBad') : undefined}>
      <input aria-invalid={bad} maxLength={31} spellCheck={false} className={`${inputClass} font-mono text-xs ${bad ? 'border-hud-danger' : ''}`} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={() => { if (bad) setDraft(value); else if (draft !== value) onRename(draft); }} />
    </Field>
  );
}

export function Params({ recipe, onChange }: { recipe: Recipe; onChange: (r: Recipe) => void }) {
  const { t } = useT();
  const params = recipe.params ?? []; const gen = recipe.generated ?? [];
  const setP = (i: number, p: Partial<Param>) => onChange({ ...recipe, params: params.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  const setG = (i: number, g: Partial<Generated>) => onChange({ ...recipe, generated: gen.map((x, j) => (j === i ? { ...x, ...g } : x)) });
  const keys = params.map((p) => p.key); const gkeys = gen.map((g) => g.key);
  const add = (p: Partial<Param> & { type: Param['type'] }, base: string, label: string) => onChange({ ...recipe, params: [...params, { key: freeKey(keys, base), label: both(label), ...p }] });
  const type = (i: number, v: Param['type']) => setP(i, { type: v, default: v === 'boolean' ? false : undefined, options: v === 'select' ? [] : undefined, min: undefined, max: undefined, pattern: undefined, consent: undefined });
  return (
    <div className="flex flex-col gap-4">
      <section className="flex flex-col gap-3">
        <h3 className="hud-label !text-hud-primary">{t('editor.params')}</h3>
        <p className="text-xs text-hud-muted">{t('editor.paramsHint')}</p>
        {params.map((p, i) => (
          <div key={`${i}:${p.key}`} data-testid={`param-${p.key}`} className="flex flex-col gap-2 rounded-md border border-hud-border bg-hud-bg/40 p-2">
            <div className="grid gap-2 sm:grid-cols-[1fr_1fr_1fr_1fr_auto]">
              <Field label={`${t('editor.label')} (FR)`}><input maxLength={300} className={inputClass} value={p.label?.fr ?? ''} onChange={(e) => setP(i, { label: { fr: e.target.value, en: p.label?.en ?? '' } })} /></Field>
              <Field label={`${t('editor.label')} (EN)`}><input maxLength={300} className={inputClass} value={p.label?.en ?? ''} onChange={(e) => setP(i, { label: { fr: p.label?.fr ?? '', en: e.target.value } })} /></Field>
              <Field label={t('editor.type')}><select className={inputClass} value={p.type} onChange={(e) => type(i, e.target.value as Param['type'])}>{(['string', 'number', 'boolean', 'select'] as const).map((x) => <option key={x} value={x}>{t(`paramType.${x}`)}</option>)}</select></Field>
              <KeyInput value={p.key} taken={keys} onRename={(k) => onChange(renameKey(recipe, 'param', p.key, k))} />
              <IconButton icon="trash" className="self-end" label={t('editor.removeItem', { item: p.key })} onClick={() => onChange({ ...recipe, params: params.filter((_, j) => j !== i) })} />
            </div>
            <div className="flex flex-wrap items-end gap-2">
              {p.type === 'select' && <div className="flex flex-1 flex-col gap-1"><span className="hud-label">{t('editor.options')}</span><ListInput label={t('editor.options')} value={(p.options ?? []).map(String)} onChange={(options) => setP(i, { options })} /></div>}
              {p.type === 'boolean' ? (
                <>
                  {!p.consent && <Check label={t('editor.defaultOn')} checked={p.default === true} onChange={(v) => setP(i, { default: v })} />}
                  <Check label={t('editor.consent')} hint={t('editor.consentHint')} checked={!!p.consent} onChange={(v) => setP(i, v ? { consent: p.label, required: true, default: undefined } : { consent: undefined, required: undefined })} />
                </>
              ) : (
                <>
                  <Field label={t('editor.default')}>{p.type === 'select'
                    ? <select className={inputClass} value={String(p.default ?? '')} onChange={(e) => setP(i, { default: e.target.value || undefined })}><option value="" />{(p.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}</select>
                    : <input type={p.type === 'number' ? 'number' : 'text'} className={inputClass} value={String(p.default ?? '')} onChange={(e) => setP(i, { default: e.target.value === '' ? undefined : p.type === 'number' ? Number(e.target.value) : e.target.value })} />}</Field>
                  {p.type === 'number' && (['min', 'max'] as const).map((k) => <Field key={k} label={t(`editor.${k}`)} className="w-24"><input type="number" className={inputClass} value={p[k] ?? ''} onChange={(e) => setP(i, { [k]: e.target.value === '' ? undefined : Number(e.target.value) })} /></Field>)}
                  <Check label={t('editor.required')} checked={p.required === true} onChange={(v) => setP(i, { required: v || undefined })} />
                </>
              )}
            </div>
            {p.consent && <div className="grid gap-2 sm:grid-cols-2">{(['fr', 'en'] as const).map((l) => <Field key={l} label={`${t('editor.consentText')} (${l.toUpperCase()})`}><input maxLength={300} className={inputClass} value={p.consent![l]} onChange={(e) => setP(i, { consent: { ...p.consent!, [l]: e.target.value } })} /></Field>)}</div>}
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          <Button disabled={params.length >= 12} onClick={() => add({ type: 'number', default: 8080, min: 1, max: 65535 }, 'port', 'Port')}>{t('editor.addPort')}</Button>
          <Button disabled={params.length >= 12} onClick={() => add({ type: 'string' }, 'param', t('editor.newParam'))}>{t('editor.addParam')}</Button>
        </div>
      </section>
      <section className="flex flex-col gap-3">
        <h3 className="hud-label !text-hud-primary">{t('editor.secrets')}</h3>
        <p className="text-xs text-hud-muted">{t('editor.secretsHint')}</p>
        {gen.map((g, i) => (
          <div key={`${i}:${g.key}`} data-testid={`secret-${g.key}`} className="grid gap-2 rounded-md border border-hud-border bg-hud-bg/40 p-2 sm:grid-cols-[1fr_1fr_1fr_auto]">
            <KeyInput value={g.key} taken={gkeys} onRename={(k) => onChange(renameKey(recipe, 'secret', g.key, k))} />
            <Field label={t('editor.type')}><select className={inputClass} value={g.kind} onChange={(e) => setG(i, { kind: e.target.value as Generated['kind'] })}><option value="password">{t('secretKind.password')}</option><option value="token">{t('secretKind.token')}</option></select></Field>
            <Field label={t('editor.length')}><input type="number" min={12} max={64} className={inputClass} value={g.length ?? 24} onChange={(e) => setG(i, { length: Number(e.target.value) })} /></Field>
            <IconButton icon="trash" className="self-end" label={t('editor.removeItem', { item: g.key })} onClick={() => onChange({ ...recipe, generated: gen.filter((_, j) => j !== i) })} />
          </div>
        ))}
        <Button className="self-start" disabled={gen.length >= 6} onClick={() => onChange({ ...recipe, generated: [...gen, { key: freeKey(gkeys, 'password'), kind: 'password', length: 24 }] })}>{t('editor.addSecret')}</Button>
      </section>
    </div>
  );
}
