import { useTranslation } from 'react-i18next';
import { inputClass } from '@ologicos/sdk';
import { Button } from '@ologicos/sdk';
import { freshCaseId, MAX_CASES, MAX_EXECUTOR_PROMPT, MAX_INTENT_PROMPT, MULTI_FIELDS, SWITCH_DEFAULT, SWITCH_FIELDS, type Case, type FlowData } from './model';

type P = Record<string, unknown>;
const numOrNull = (v: string): number | null => (v.trim() === '' ? null : Number(v));
const TOOL_NAME = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
const CASE_VALUE = /^[A-Za-z0-9_-]{1,64}$/;
// Recette : id qualifié autorisé (`<module>.<recette>`, `custom.<id>`), un seul point (miroir de `RECIPE_REF`, workflow/schema.js).
const RECIPE_VALUE = /^[A-Za-z0-9_-]{1,64}(\.[A-Za-z0-9_-]{1,64})?$/;
const FIXED_VALUES: Record<string, string[]> = { mode: ['full', 'readonly'], role: ['admin', 'operator', 'viewer'], action: ['read', 'change'] };

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return <label className="flex flex-col gap-1 text-xs"><span className="hud-label">{label}</span>{children}{hint && <span className="text-hud-muted">{hint}</span>}</label>;
}

/** Paramètres du nœud sélectionné. Les bornes sont celles du serveur, qui revalide tout à l'enregistrement. */
export function NodeInspector({ nodeId, data, readOnly, specialists, toolNames, onChange }: {
  nodeId: string; data: FlowData; readOnly: boolean; specialists: string[]; toolNames: string[]; onChange: (params: P) => void;
}) {
  const { t } = useTranslation('mod:ologicos-copilot');
  const p = data.params;
  const set = (patch: P) => onChange({ ...p, ...patch });
  /** Zone de texte d'un prompt (vide = aucun) ; jamais tronquée : la limite est celle du serveur. */
  const prompt = (key: string, max: number, label: string, hint: string) => {
    const v = typeof p[key] === 'string' ? (p[key] as string) : '';
    return (
      <Field label={label} hint={`${hint} (${v.length}/${max})`}>
        <textarea className={inputClass} rows={5} maxLength={max} disabled={readOnly} data-testid={`wf-${key}`} value={v}
          onChange={(e) => set({ [key]: e.target.value === '' ? null : e.target.value })} />
      </Field>
    );
  };
  const num = (key: string, min: number, max: number, step = 1) => (
    <input className={inputClass} type="number" min={min} max={max} step={step} disabled={readOnly} placeholder={t('workflow.inherit')}
      value={p[key] == null ? '' : String(p[key])} onChange={(e) => set({ [key]: numOrNull(e.target.value) })} />
  );

  return (
    <div className="grid gap-3" data-testid="wf-inspector">
      <div>
        <h3 className="text-sm font-semibold">{t(`workflow.nodes.${data.type}.name`)}</h3>
        <p className="text-xs text-hud-muted">{t(`workflow.nodes.${data.type}.desc`)}</p>
      </div>

      {data.type === 'intent' && (
        <>
          <Field label={t('workflow.params.minConfidence')} hint={t('workflow.range', { min: 0, max: 1 })}>{num('minConfidence', 0, 1, 0.05)}</Field>
          <Field label={t('workflow.params.timeoutSec')} hint={t('workflow.range', { min: 3, max: 120 })}>{num('timeoutSec', 3, 120)}</Field>
          {prompt('systemPrompt', MAX_INTENT_PROMPT, t('workflow.params.routerPrompt'), t('workflow.routerPromptHint'))}
        </>
      )}

      {data.type === 'multiswitch' && (() => {
        const field = String(p.field); const cases = (p.cases as Case[] | undefined) ?? [];
        const options = field === 'specialist' ? specialists : FIXED_VALUES[field] ?? null; // `recipe` : saisie libre
        const taken = new Set(cases.map((c) => c.value));
        const invalid = (c: Case) => !(field === 'recipe' ? RECIPE_VALUE : CASE_VALUE).test(c.value) || cases.filter((x) => x.value === c.value).length > 1;
        const patchCase = (id: string, value: string) => set({ cases: cases.map((c) => (c.id === id ? { ...c, value } : c)) });
        const nextValue = () => (options ? options.find((o) => !taken.has(o)) ?? '' : `recipe-${cases.length + 1}`);
        return (
          <>
            <Field label={t('workflow.params.field')}>
              <select className={inputClass} disabled={readOnly} value={field} onChange={(e) => onChange({ field: e.target.value, cases: [{ id: 'c1', value: e.target.value === 'specialist' ? specialists[0] ?? 'general' : (FIXED_VALUES[e.target.value]?.[0] ?? 'recipe-1') }] })}>
                {MULTI_FIELDS.map((f) => <option key={f} value={f}>{t(`workflow.fields.${f}`)}</option>)}
              </select>
            </Field>
            <fieldset className="grid gap-1.5" data-testid="wf-cases">
              <legend className="hud-label">{t('workflow.params.cases')}</legend>
              {cases.map((c, i) => (
                <div key={c.id} className="flex items-center gap-1">
                  <span className="w-5 shrink-0 text-center text-hud-muted">{i + 1}</span>
                  {options
                    ? <select className={inputClass} disabled={readOnly} aria-label={t('workflow.params.caseValue', { n: i + 1 })} aria-invalid={invalid(c)} value={c.value} onChange={(e) => patchCase(c.id, e.target.value)}>
                      {!options.includes(c.value) && <option value={c.value}>{c.value}</option>}
                      {options.map((o) => <option key={o} value={o}>{field === 'specialist' ? t(`specialists.${o}.name`, { defaultValue: o }) : o}</option>)}
                    </select>
                    : <input className={inputClass} maxLength={129} disabled={readOnly} aria-label={t('workflow.params.caseValue', { n: i + 1 })} aria-invalid={invalid(c)} value={c.value} onChange={(e) => patchCase(c.id, e.target.value)} />}
                  <button type="button" disabled={readOnly || cases.length <= 1} aria-label={t('workflow.removeCase', { n: i + 1 })} onClick={() => set({ cases: cases.filter((x) => x.id !== c.id) })}
                    className="rounded border border-hud-border px-1.5 text-hud-muted hover:text-hud-danger disabled:opacity-40">−</button>
                </div>
              ))}
              <Button type="button" disabled={readOnly || cases.length >= MAX_CASES || (!!options && options.every((o) => taken.has(o)))} onClick={() => set({ cases: [...cases, { id: freshCaseId(cases), value: nextValue() }] })}>{t('workflow.addCase')}</Button>
            </fieldset>
            <p className="text-xs text-hud-muted">{t('workflow.multiHelp')}</p>
          </>
        );
      })()}

      {data.type === 'switch' && (() => {
        const field = String(p.field); const ops = SWITCH_FIELDS[field] ?? [];
        const valueInput = field === 'confidence'
          ? <input className={inputClass} type="number" min={0} max={1} step={0.05} disabled={readOnly} value={String(p.value ?? '')} onChange={(e) => set({ value: e.target.value === '' ? '' : Number(e.target.value) })} />
          : field === 'fallback' ? <select className={inputClass} disabled={readOnly} value={String(p.value)} onChange={(e) => set({ value: e.target.value })}><option value="true">{t('workflow.yes')}</option><option value="false">{t('workflow.no')}</option></select>
            : field === 'action' ? <select className={inputClass} disabled={readOnly} value={String(p.value)} onChange={(e) => set({ value: e.target.value })}><option value="read">read</option><option value="change">change</option></select>
            : field === 'mode' ? <select className={inputClass} disabled={readOnly} value={String(p.value)} onChange={(e) => set({ value: e.target.value })}><option value="full">full</option><option value="readonly">readonly</option></select>
              : field === 'role' ? <select className={inputClass} disabled={readOnly} value={String(p.value)} onChange={(e) => set({ value: e.target.value })}>{['admin', 'operator', 'viewer'].map((r) => <option key={r} value={r}>{r}</option>)}</select>
                : field === 'specialist' ? <select className={inputClass} disabled={readOnly} value={String(p.value)} onChange={(e) => set({ value: e.target.value })}>{specialists.map((s) => <option key={s} value={s}>{t(`specialists.${s}.name`, { defaultValue: s })}</option>)}</select>
                  : <input className={inputClass} maxLength={129} disabled={readOnly || p.op === 'exists'} value={String(p.value ?? '')} onChange={(e) => set({ value: e.target.value })} />;
        return (
          <>
            <Field label={t('workflow.params.field')}>
              <select className={inputClass} disabled={readOnly} value={field} onChange={(e) => onChange({ field: e.target.value, ...SWITCH_DEFAULT[e.target.value] })}>
                {Object.keys(SWITCH_FIELDS).map((f) => <option key={f} value={f}>{t(`workflow.fields.${f}`)}</option>)}
              </select>
            </Field>
            <Field label={t('workflow.params.op')}>
              <select className={inputClass} disabled={readOnly} value={String(p.op)} onChange={(e) => set({ op: e.target.value })}>
                {ops.map((o) => <option key={o} value={o}>{t(`workflow.ops.${o}`)}</option>)}
              </select>
            </Field>
            {p.op !== 'exists' && <Field label={t('workflow.params.value')}>{valueInput}</Field>}
            <p className="text-xs text-hud-muted">{t('workflow.switchHelp')}</p>
          </>
        );
      })()}

      {data.type === 'specialist' && (
        <>
          <Field label={t('workflow.params.specialistMode')}>
            <select className={inputClass} disabled={readOnly} value={String(p.mode)} onChange={(e) => onChange(e.target.value === 'fixed' ? { mode: 'fixed', specialistId: specialists[0] ?? 'general' } : { mode: 'router', specialistId: null })}>
              <option value="router">{t('workflow.fromRouter')}</option><option value="fixed">{t('workflow.fixed')}</option>
            </select>
          </Field>
          {p.mode === 'fixed' && (
            <Field label={t('workflow.params.specialist')}>
              <select className={inputClass} disabled={readOnly} value={String(p.specialistId ?? '')} onChange={(e) => set({ specialistId: e.target.value })}>
                {specialists.map((s) => <option key={s} value={s}>{t(`specialists.${s}.name`, { defaultValue: s })}</option>)}
              </select>
            </Field>
          )}
        </>
      )}

      {data.type === 'tools' && (() => {
        const list = Array.isArray(p.alwaysTools) ? (p.alwaysTools as string[]) : [];
        const bad = list.some((n) => !TOOL_NAME.test(n)) || list.length > 8;
        return (
          <>
            <label className="flex items-center gap-2 text-xs"><input type="checkbox" disabled={readOnly} checked={p.keepSession !== false} onChange={(e) => set({ keepSession: e.target.checked })} />{t('workflow.params.keepSession')}</label>
            <Field label={t('workflow.params.alwaysTools')} hint={t('workflow.alwaysHelp')}>
              <select className={inputClass} disabled={readOnly || list.length >= 8} value="" aria-label={t('workflow.params.alwaysTools')}
                onChange={(e) => { if (e.target.value) set({ alwaysTools: [...list, e.target.value] }); }}>
                <option value="">{t('workflow.alwaysAdd')}</option>
                {toolNames.filter((n) => !list.includes(n)).map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
              <ul className="mt-1 flex flex-wrap gap-1">
                {list.map((n) => (
                  <li key={n} className={`flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs ${toolNames.includes(n) ? 'border-hud-border text-hud-text' : 'border-hud-danger text-hud-danger'}`}>
                    <span className="font-mono">{n}</span>
                    {!readOnly && <button type="button" aria-label={t('workflow.alwaysRemove', { name: n })} onClick={() => set({ alwaysTools: list.filter((x) => x !== n) })}>×</button>}
                  </li>
                ))}
              </ul>
              {bad && <span className="text-hud-danger">{t('workflow.alwaysInvalid')}</span>}
            </Field>
          </>
        );
      })()}

      {data.type === 'executor' && (
        <>
          <Field label={t('workflow.params.maxToolIterations')} hint={t('workflow.range', { min: 1, max: 20 })}>{num('maxToolIterations', 1, 20)}</Field>
          {prompt('systemPrompt', MAX_EXECUTOR_PROMPT, t('workflow.params.executorPrompt'), t('workflow.executorPromptHint'))}
        </>
      )}

      {data.type === 'guard' && ['promiseGuard', 'failureGuard'].map((k) => (
        <label key={k} className="flex items-center gap-2 text-xs"><input type="checkbox" disabled={readOnly} checked={p[k] !== false} onChange={(e) => set({ [k]: e.target.checked })} />{t(`workflow.params.${k}`)}</label>
      ))}

      {data.type === 'clarify' && ['onAmbiguous', 'onMissing'].map((k) => (
        <label key={k} className="flex items-center gap-2 text-xs"><input type="checkbox" disabled={readOnly} checked={p[k] !== false} onChange={(e) => set({ [k]: e.target.checked })} />{t(`workflow.params.${k}`)}</label>
      ))}

      {data.type === 'plan' && <Field label={t('workflow.params.minSteps')} hint={t('workflow.range', { min: 2, max: 8 })}>{num('minSteps', 2, 8)}</Field>}

      {data.type === 'verify' && (
        <>
          <Field label={t('workflow.params.attempts')} hint={t('workflow.range', { min: 1, max: 5 })}>{num('attempts', 1, 5)}</Field>
          <Field label={t('workflow.params.delaySec')} hint={t('workflow.range', { min: 0, max: 15 })}>{num('delaySec', 0, 15)}</Field>
        </>
      )}

      {(data.type === 'input' || data.type === 'output') && <p className="text-xs text-hud-muted">{t('workflow.noParams')}</p>}
    </div>
  );
}
