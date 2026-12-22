import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass } from '@ologicos/sdk';
import { lkList, strList, type Field, type FieldsOf, type Lookups, type Values } from '../proxyFields';

const MASK = '********';
const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

/** Valeurs initiales d'une création : défauts déclarés par les champs. */
export const defaultsOf = (fields: Field[]): Values => Object.fromEntries(fields.filter((f) => f.def !== undefined).map((f) => [f.key, f.def]));

/** Valeurs du formulaire → corps de requête. Champs masqués ignorés ; vides omis (sauf effacement explicite à l'édition). */
export function toPayload(fields: Field[], v: Values, edit: boolean): Values {
  const out: Values = {};
  for (const f of fields) {
    const x = v[f.key];
    if (f.type === 'switch') out[f.key] = x === true;
    else if (f.type === 'number') { if (x !== '' && x !== undefined && x !== null) out[f.key] = Number(x); }
    else if (f.type === 'password') { if (!isEmpty(x) && x !== MASK) out[f.key] = x; }
    else if (f.type === 'multiselect' || f.type === 'tags') { if (edit || !isEmpty(x)) out[f.key] = Array.isArray(x) ? x : []; }
    else if (!isEmpty(x)) out[f.key] = x;
    else if (edit && f.blank) out[f.key] = '';
  }
  return out;
}

const fieldInvalid = (f: Field, x: unknown): boolean => {
  if (f.req && f.type !== 'switch' && isEmpty(x)) return true;
  if (f.type === 'number' && !isEmpty(x)) { const n = Number(x); return !Number.isInteger(n) || (f.min !== undefined && n < f.min) || (f.max !== undefined && n > f.max); }
  return false;
};

/** Détails « champ: message » renvoyés par le serveur → message par champ. */
export function fieldErrors(details: string[]): { byField: Record<string, string>; other: string[] } {
  const byField: Record<string, string> = {}; const other: string[] = [];
  for (const d of details) { const i = d.indexOf(': '); if (i > 0) byField[d.slice(0, i)] = d.slice(i + 2); else other.push(d); }
  return { byField, other };
}

function Tags({ value, onChange, label }: { value: string[]; onChange: (v: string[]) => void; label: string }) {
  const { t } = useTranslation('mod:opnsense');
  const [draft, setDraft] = useState('');
  const add = () => { const x = draft.trim(); if (x && !value.includes(x)) onChange([...value, x]); setDraft(''); };
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap gap-1">{value.map((x) => (
        <span key={x} className="flex items-center gap-1 rounded border border-hud-border px-1.5 py-0.5 text-xs">{x}
          <button type="button" aria-label={t('crud.removeItem', { name: x })} className="text-hud-muted hover:text-hud-danger" onClick={() => onChange(value.filter((y) => y !== x))}>×</button></span>))}</div>
      <div className="flex gap-1">
        <input className={inputClass} aria-label={label} value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
        <Button type="button" onClick={add} disabled={!draft.trim()}>{t('crud.addItem')}</Button>
      </div>
    </div>);
}

/** Sélection multiple ORDONNÉE : l'ordre des éléments sélectionnés est celui envoyé au serveur (ex. règles d'un frontend). */
function Ordered({ value, items, onChange, label }: { value: string[]; items: { uuid: string; name: string }[]; onChange: (v: string[]) => void; label: string }) {
  const { t } = useTranslation('mod:opnsense');
  const name = (u: string) => items.find((i) => i.uuid === u)?.name ?? u;
  const move = (i: number, d: number) => { const a = [...value]; const j = i + d; if (j < 0 || j >= a.length) return; [a[i], a[j]] = [a[j]!, a[i]!]; onChange(a); };
  const free = items.filter((i) => !value.includes(i.uuid));
  return (
    <div className="flex flex-col gap-1">
      <ol className="flex flex-col gap-1">{value.map((u, i) => (
        <li key={u} className="flex items-center gap-1 rounded border border-hud-border px-1.5 py-0.5 text-sm"><span className="flex-1 truncate">{name(u)}</span>
          <button type="button" aria-label={t('crud.moveUp', { name: name(u) })} disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
          <button type="button" aria-label={t('crud.moveDown', { name: name(u) })} disabled={i === value.length - 1} onClick={() => move(i, 1)}>↓</button>
          <button type="button" aria-label={t('crud.removeItem', { name: name(u) })} className="text-hud-muted hover:text-hud-danger" onClick={() => onChange(value.filter((x) => x !== u))}>×</button></li>))}</ol>
      <select className={inputClass} aria-label={label} value="" onChange={(e) => { if (e.target.value) onChange([...value, e.target.value]); }}>
        <option value="">{t('crud.addItem')}…</option>{free.map((i) => <option key={i.uuid} value={i.uuid}>{i.name}</option>)}</select>
    </div>);
}

export interface DrawerProps {
  title: string; fields: FieldsOf; lookups: Lookups | null; initial?: Values; edit: boolean; busy: boolean;
  error: string | null; details: string[]; onSave: (payload: Values) => void; onCancel: () => void;
}

export default function EntityDrawer({ title, fields, lookups, initial, edit, busy, error, details, onSave, onCancel }: DrawerProps) {
  const { t } = useTranslation('mod:opnsense');
  const lk = lookups ?? {};
  const resolve = (v: Values): Field[] => (typeof fields === 'function' ? fields(lk, v) : fields);
  const [v, setV] = useState<Values>(() => ({ ...defaultsOf(resolve({})), ...initial }));
  const all = resolve(v);
  const visible = all.filter((f) => !f.showIf || f.showIf(v));
  const set = (k: string, x: unknown) => setV((p) => ({ ...p, [k]: x }));
  const valid = visible.every((f) => !fieldInvalid(f, v[f.key]));
  const { byField, other } = fieldErrors(details);
  const label = (f: Field) => t(`fields.${f.key}`, { defaultValue: f.key });
  const optLabel = (o: string) => t(`opt.${o}`, { defaultValue: o });

  const control = (f: Field) => {
    const x = v[f.key];
    const l = label(f);
    switch (f.type) {
      case 'switch': return <input type="checkbox" aria-label={l} checked={x === true} onChange={(e) => set(f.key, e.target.checked)} />;
      case 'number': return <input className={inputClass} type="number" aria-label={l} min={f.min} max={f.max} value={x === undefined || x === null ? '' : String(x)} onChange={(e) => set(f.key, e.target.value)} />;
      case 'password': return <input className={inputClass} type="password" autoComplete="new-password" aria-label={l} value={String(x ?? '')} placeholder={edit ? t('crud.secretKeep') : ''} onFocus={(e) => { if (e.target.value === MASK) set(f.key, ''); }} onChange={(e) => set(f.key, e.target.value)} />;
      case 'tags': return <Tags label={l} value={Array.isArray(x) ? (x as string[]) : []} onChange={(a) => set(f.key, a)} />;
      case 'multiselect': return <Ordered label={l} items={lkList(lk, f.lookup)} value={Array.isArray(x) ? (x as string[]) : []} onChange={(a) => set(f.key, a)} />;
      case 'select': {
        const opts = f.lookup ? lkList(lk, f.lookup).map((i) => ({ value: i.uuid, label: i.name })) : (f.options ?? strList(lk, f.optionsFrom)).map((o) => ({ value: o, label: optLabel(o) }));
        const known = opts.some((o) => o.value === x);
        return (
          <select className={inputClass} aria-label={l} value={String(x ?? '')} onChange={(e) => set(f.key, e.target.value)}>
            {(!f.req || f.blank) && <option value="">—</option>}
            {x !== undefined && x !== '' && !known && <option value={String(x)}>{String(x)}</option>}
            {opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>);
      }
      default: return <input className={inputClass} aria-label={l} value={String(x ?? '')} onChange={(e) => set(f.key, e.target.value)} />;
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-hud-bg/70" role="presentation">
      <form role="dialog" aria-modal="true" aria-label={title} data-testid="opnsense-drawer" className="flex h-full w-full max-w-lg flex-col gap-3 overflow-auto border-l border-hud-border bg-hud-surface-strong backdrop-blur-md p-4 shadow-hud-glow"
        onSubmit={(e) => { e.preventDefault(); if (valid && !busy) onSave(toPayload(visible, v, edit)); }}>
        <h3 className="text-hud-primary">{title}</h3>
        {error && <p role="alert" className="text-sm text-hud-danger" data-testid="opnsense-drawer-error">{t(`errors.${error}`, { defaultValue: error })}</p>}
        {other.length > 0 && <pre className="whitespace-pre-wrap rounded border border-hud-danger p-2 text-xs text-hud-danger">{other.join('\n')}</pre>}
        {visible.map((f) => (
          <div key={f.key} className="flex flex-col gap-1 text-sm">
            {f.type === 'switch'
              ? <label className="flex items-center gap-2">{control(f)}<span>{label(f)}</span></label>
              : <><span className="hud-label">{label(f)}{f.req ? ' *' : ''}</span>{control(f)}</>}
            {f.hint && <span className="text-xs text-hud-muted">{t(`hints.${f.key}`, { defaultValue: '' })}</span>}
            {byField[f.key] && <span role="alert" className="text-xs text-hud-danger">{byField[f.key]}</span>}
          </div>))}
        <div className="mt-auto flex justify-end gap-2 pt-2">
          <Button type="button" onClick={onCancel}>{t('cancel')}</Button>
          <Button type="submit" variant="primary" disabled={!valid || busy}>{t('save')}</Button>
        </div>
      </form>
    </div>
  );
}
