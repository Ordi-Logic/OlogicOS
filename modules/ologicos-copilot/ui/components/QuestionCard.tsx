import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass, useIsPocket } from '@ologicos/sdk';
import { api, type Answer, type Question, type QuestionField } from '../api';

const isFilled = (f: QuestionField, v: Answer | undefined) =>
  f.type === 'boolean' || !f.required || (Array.isArray(v) ? v.length > 0 : typeof v === 'string' ? !!v.trim() : v !== undefined);

/** Formulaire posé par l'assistant : le tour est suspendu côté serveur jusqu'à la réponse (ou « Passer »). */
export function QuestionCard({ question }: { question: Question }) {
  const { t } = useTranslation('mod:ologicos-copilot');
  const pocket = useIsPocket();
  const [values, setValues] = useState<Record<string, Answer>>(() => Object.fromEntries(question.fields.filter((f) => f.type === 'boolean').map((f) => [f.id, false])));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  const set = (id: string, v: Answer | undefined) => setValues((s) => {
    const next = { ...s };
    if (v === undefined) delete next[id]; else next[id] = v;
    return next;
  });
  const send = async (body: { answers: Record<string, Answer> } | { skip: true }) => {
    setBusy(true); setErr(false);
    try { await api.answer(question.questionId, body); } catch { setErr(true); setBusy(false); }
  };
  const ready = question.fields.every((f) => isFilled(f, values[f.id]));
  const touch = pocket ? 'min-h-11' : '';
  const choiceButton = (key: string, label: string, pressed: boolean, onClick: () => void) => (
    <button key={key} type="button" aria-pressed={pressed} disabled={busy} onClick={onClick}
      className={`min-w-16 flex-1 rounded border px-3 py-1.5 transition-colors disabled:opacity-50 ${touch} ${pressed ? 'border-hud-accent bg-hud-surface font-semibold text-hud-primary shadow-hud-glow' : 'border-hud-border hover:border-hud-accent'}`}>
      {label}
    </button>
  );

  const control = (f: QuestionField) => {
    const v = values[f.id];
    switch (f.type) {
      case 'number':
        return <input type="number" className={`${inputClass} ${touch}`} aria-label={f.label} disabled={busy} value={typeof v === 'number' ? v : ''} onChange={(e) => set(f.id, e.target.value === '' || !Number.isFinite(Number(e.target.value)) ? undefined : Number(e.target.value))} />;
      case 'boolean':
        return <div className="flex flex-wrap gap-2">{[true, false].map((b) => choiceButton(String(b), t(b ? 'question.yes' : 'question.no'), v === b, () => set(f.id, b)))}</div>;
      case 'choice':
      case 'multichoice':
      case 'instance':
      case 'storage': {
        const multi = f.type === 'multichoice' || !!f.multiple;
        const picked = Array.isArray(v) ? v : [];
        const options: { value: string; label: string; hint?: string }[] = f.items ?? (f.options ?? []).map((o) => ({ value: o, label: o }));
        // Les instances et stockages gardent la liste (nom + précision), même courte.
        if (!f.items && options.length < 4) {
          return (
            <div className="flex flex-wrap gap-2">
              {options.map(({ value: o }) => (multi
                ? choiceButton(o, o, picked.includes(o), () => set(f.id, picked.includes(o) ? picked.filter((x) => x !== o) : [...picked, o]))
                : choiceButton(o, o, v === o, () => set(f.id, v === o && !f.required ? undefined : o))))}
            </div>
          );
        }
        return (
          <div className="grid max-h-60 gap-1 overflow-y-auto">
            {options.map(({ value: o, label, hint }) => (
              <label key={o} className={`flex items-center gap-2 rounded border border-hud-border px-2 py-1 hover:border-hud-accent ${touch}`}>
                <input type={multi ? 'checkbox' : 'radio'} name={`${question.questionId}-${f.id}`} disabled={busy}
                  checked={multi ? picked.includes(o) : v === o}
                  onChange={(e) => set(f.id, multi ? (e.target.checked ? [...picked, o] : picked.filter((x) => x !== o)) : o)} />
                <span>{label}</span>
                {hint && <span className="ml-auto text-hud-muted">{hint}</span>}
              </label>
            ))}
          </div>
        );
      }
      default:
        return <textarea rows={2} className={inputClass} aria-label={f.label} disabled={busy} maxLength={4000} value={typeof v === 'string' ? v : ''} onChange={(e) => set(f.id, e.target.value || undefined)} />;
    }
  };

  return (
    <form data-testid="question-card" aria-label={question.title} className="my-2 rounded-md border-2 border-hud-accent bg-hud-surface-strong p-3 text-xs text-hud-text shadow-hud-glow"
      onSubmit={(e) => { e.preventDefault(); if (ready && !busy) void send({ answers: values }); }}>
      <div className="mb-2 text-sm font-semibold text-hud-primary">{question.title}</div>
      <div className="grid gap-3">
        {question.fields.map((f) => (
          <fieldset key={f.id} className="grid gap-1">
            <legend className="mb-1 text-hud-muted">{f.label}{f.required && f.type !== 'boolean' ? ' *' : ''}</legend>
            {control(f)}
          </fieldset>
        ))}
      </div>
      {err && <p role="alert" className="mt-2 text-hud-danger">{t('question.failed')}</p>}
      <div className={`mt-3 flex gap-2 ${pocket ? '[&>button]:min-h-12 [&>button]:flex-1' : 'justify-end'}`}>
        <Button type="button" disabled={busy} onClick={() => void send({ skip: true })}>{t('question.skip')}</Button>
        <Button type="submit" variant="primary" disabled={busy || !ready}>{t('question.submit')}</Button>
      </div>
    </form>
  );
}
