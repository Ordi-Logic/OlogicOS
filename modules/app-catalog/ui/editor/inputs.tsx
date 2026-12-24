import { useEffect, useRef, useState } from 'react';
import { Button, IconButton, inputClass } from '@ologicos/sdk';
import { useT } from '../common';
import { numericParams, type Variable } from './model';
import type { Ready, Recipe } from '../api';

/** Champ texte où l'on insère une variable à l'endroit du curseur, sans connaître la syntaxe `{{…}}`. */
export function VarInput({ value, onChange, vars, label, rows, mono = true, placeholder, maxLength }: { value: string; onChange: (v: string) => void; vars: Variable[]; label: string; rows?: number; mono?: boolean; placeholder?: string; maxLength?: number }) {
  const { t } = useT();
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const insert = (v: string) => {
    const el = ref.current; const a = el?.selectionStart ?? value.length; const b = el?.selectionEnd ?? a;
    onChange(value.slice(0, a) + v + value.slice(b));
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(a + v.length, a + v.length); });
  };
  const props = { ref, value, placeholder, maxLength, 'aria-label': label, className: `${inputClass} ${mono ? 'font-mono text-xs' : ''} w-full`, onChange: (e: { target: { value: string } }) => onChange(e.target.value) };
  return (
    <div className="flex items-start gap-1">
      {rows ? <textarea rows={rows} spellCheck={false} {...props} /> : <input {...props} />}
      {vars.length > 0 && (
        <select aria-label={t('editor.insertVar', { field: label })} title={t('editor.insertVarHint')} className={`${inputClass} !w-14 shrink-0`} value="" onChange={(e) => { if (e.target.value) insert(e.target.value); }}>
          <option value="">{'{ }'}</option>
          {vars.map((v) => <option key={v.value} value={v.value}>{v.label}</option>)}
        </select>
      )}
    </div>
  );
}

/** Liste saisie en texte (une valeur par ligne, ou séparées par des espaces) : le texte brut reste éditable pendant la frappe. */
export function ListInput({ value, onChange, label, lines = false, placeholder }: { value: string[]; onChange: (v: string[]) => void; label: string; lines?: boolean; placeholder?: string }) {
  const parse = (s: string) => (lines ? s.split('\n') : s.split(/[\s,]+/)).map((x) => x.trim()).filter(Boolean);
  const [raw, setRaw] = useState(value.join(lines ? '\n' : ' '));
  useEffect(() => { if (parse(raw).join('\n') !== value.join('\n')) setRaw(value.join(lines ? '\n' : ' ')); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const props = { value: raw, placeholder, 'aria-label': label, spellCheck: false, className: `${inputClass} w-full font-mono text-xs`, onChange: (e: { target: { value: string } }) => { setRaw(e.target.value); onChange(parse(e.target.value)); } };
  return lines ? <textarea rows={Math.min(8, Math.max(3, value.length + 1))} {...props} /> : <input {...props} />;
}

/** Commandes : un bloc de texte par étape (chacune peut tenir sur plusieurs lignes). */
export function CommandList({ value = [], onChange, vars, label, add }: { value?: string[]; onChange: (v: string[]) => void; vars: Variable[]; label: string; add: string }) {
  const { t } = useT();
  return (
    <div className="flex flex-col gap-2">
      <span className="hud-label">{label}</span>
      {value.map((c, i) => (
        <div key={i} className="flex items-start gap-1">
          <div className="min-w-0 flex-1"><VarInput rows={Math.min(10, Math.max(2, c.split('\n').length))} label={`${label} ${i + 1}`} value={c} vars={vars} onChange={(v) => onChange(value.map((x, j) => (j === i ? v : x)))} /></div>
          <IconButton icon="trash" label={t('editor.removeItem', { item: `${label} ${i + 1}` })} onClick={() => onChange(value.filter((_, j) => j !== i))} />
        </div>
      ))}
      <Button className="self-start" onClick={() => onChange([...value, ''])}>{add}</Button>
    </div>
  );
}

/** Variables d'environnement. Les lignes vivent ici : un nom vide ou en double n'efface pas la saisie en cours. */
export function KeyValues({ value = {}, onChange, vars, label, add, namePlaceholder = 'NOM' }: { value?: Record<string, string>; onChange: (v: Record<string, string>) => void; vars: Variable[]; label: string; add: string; namePlaceholder?: string }) {
  const { t } = useT();
  const record = (r: [string, string][]) => Object.fromEntries(r.filter(([k]) => k));
  const [rows, setRows] = useState<[string, string][]>(() => Object.entries(value));
  useEffect(() => { if (JSON.stringify(record(rows)) !== JSON.stringify(value)) setRows(Object.entries(value)); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (r: [string, string][]) => { setRows(r); onChange(record(r)); };
  const dup = (k: string) => !!k && rows.filter(([x]) => x === k).length > 1;
  return (
    <div className="flex flex-col gap-2">
      <span className="hud-label">{label}</span>
      {rows.map(([k, v], i) => (
        <div key={i} className="flex items-start gap-1">
          <input aria-label={t('editor.envName', { n: i + 1 })} aria-invalid={dup(k)} placeholder={namePlaceholder} spellCheck={false} className={`${inputClass} !w-2/5 font-mono text-xs ${dup(k) ? 'border-hud-danger' : ''}`} value={k} onChange={(e) => set(rows.map((r, j) => (j === i ? [e.target.value.replace(/[^A-Za-z0-9_]/g, ''), r[1]] : r)))} />
          <div className="min-w-0 flex-1"><VarInput label={t('editor.envValue', { name: k || i + 1 })} value={v} vars={vars} maxLength={300} onChange={(x) => set(rows.map((r, j) => (j === i ? [r[0], x] : r)))} /></div>
          <IconButton icon="trash" label={t('editor.removeItem', { item: k || i + 1 })} onClick={() => set(rows.filter((_, j) => j !== i))} />
        </div>
      ))}
      <Button className="self-start" onClick={() => setRows([...rows, ['', '']])}>{add}</Button>
    </div>
  );
}

/** Comment savoir que l'application est prête : un port répond, ou rien à vérifier. */
export function ReadyInput({ recipe, value, onChange }: { recipe: Recipe; value: Ready | undefined; onChange: (v: Ready) => void }) {
  const { t } = useT();
  const ports = numericParams(recipe);
  const on = value?.type !== 'none' && !!value?.portKey;
  return (
    <div className="flex flex-wrap items-end gap-2">
      <label className="flex flex-1 flex-col gap-1"><span className="hud-label">{t('editor.ready')}</span>
        <select className={inputClass} value={on ? value!.portKey : ''} onChange={(e) => onChange(e.target.value ? { type: 'tcp', portKey: e.target.value, timeoutSec: value?.timeoutSec ?? 120 } : { type: 'none' })}>
          <option value="">{t('editor.readyNone')}</option>
          {ports.map((p) => <option key={p.key} value={p.key}>{t('editor.readyPort', { port: p.key })}</option>)}
        </select>
      </label>
      {on && <label className="flex w-40 flex-col gap-1"><span className="hud-label">{t('editor.readyTimeout')}</span><input type="number" min={5} max={600} className={inputClass} value={value!.timeoutSec ?? 120} onChange={(e) => onChange({ ...value, timeoutSec: Number(e.target.value) })} /></label>}
    </div>
  );
}
