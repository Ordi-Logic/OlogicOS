// Sélecteur multiple : choix dans une liste filtrable, valeurs retenues affichées en « chips » retirables.
import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '@ologicos/sdk';

export interface ChipOption { value: string; label?: string; hint?: string }

export function ChipPicker({ label, help, value, options, onChange, placeholder, testId, max = 50, allowCustom = false }: {
  label: string; help?: string; value: string[]; options: ChipOption[]; onChange: (v: string[]) => void; placeholder?: string; testId: string; max?: number; allowCustom?: boolean;
}) {
  const { t } = useTranslation('mod:ologicos-copilot');
  const uid = useId();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const known = useMemo(() => new Map(options.map((o) => [o.value, o])), [options]);
  const matches = useMemo(() => {
    const n = q.trim().toLowerCase();
    return options.filter((o) => !value.includes(o.value) && (!n || o.value.toLowerCase().includes(n) || (o.label ?? '').toLowerCase().includes(n) || (o.hint ?? '').toLowerCase().includes(n))).slice(0, 12);
  }, [options, value, q]);
  const add = (v: string) => { const x = v.trim(); if (x && !value.includes(x) && value.length < max) onChange([...value, x]); setQ(''); };
  const custom = allowCustom && q.trim() && !known.has(q.trim()) && !value.includes(q.trim());

  return (
    <div className="flex flex-col gap-1 text-sm" data-testid={testId}>
      <label htmlFor={uid} className="hud-label">{label}</label>
      <div className="flex flex-wrap gap-1" aria-label={label} role="list">
        {value.length === 0 && <span className="text-xs text-hud-muted">{t('workflow.specialists.chips.none')}</span>}
        {value.map((v) => {
          const o = known.get(v);
          return (
            <span key={v} role="listitem" data-testid={`${testId}-chip-${v}`} title={o?.hint ?? (o ? undefined : t('workflow.specialists.chips.unknown'))}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs ${o || allowCustom ? 'border-hud-accent bg-hud-surface text-hud-primary' : 'border-hud-warn text-hud-warn'}`}>
              {o?.label ?? v}
              <button type="button" aria-label={t('workflow.specialists.chips.remove', { name: o?.label ?? v })} className="hover:text-hud-danger" onClick={() => onChange(value.filter((x) => x !== v))}><Icon name="x" size={11} /></button>
            </span>
          );
        })}
      </div>
      <div className="relative">
        <input id={uid} className="w-full rounded-md border border-hud-border bg-hud-surface px-2 py-1 text-sm text-hud-primary" role="combobox" aria-expanded={open} aria-controls={`${uid}-list`} autoComplete="off"
          value={q} placeholder={placeholder ?? t('workflow.specialists.chips.search')} disabled={value.length >= max}
          onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 120)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (matches[0] && !custom) add(matches[0].value); else if (custom) add(q); } else if (e.key === 'Backspace' && !q && value.length) onChange(value.slice(0, -1)); else if (e.key === 'Escape') setOpen(false); }} />
        {open && (matches.length > 0 || custom) && (
          <ul id={`${uid}-list`} role="listbox" className="absolute z-20 mt-1 max-h-56 w-full overflow-y-auto rounded-md border border-hud-border bg-hud-surface shadow-hud-glow">
            {matches.map((o) => (
              <li key={o.value} role="option" aria-selected={false}>
                <button type="button" className="flex w-full flex-col px-2 py-1 text-left text-xs hover:bg-hud-accent/10" onMouseDown={(e) => e.preventDefault()} onClick={() => add(o.value)}>
                  <span className="text-hud-primary">{o.label ?? o.value}</span>{o.hint && <span className="truncate text-hud-muted">{o.hint}</span>}
                </button>
              </li>
            ))}
            {custom && <li role="option" aria-selected={false}><button type="button" className="w-full px-2 py-1 text-left text-xs hover:bg-hud-accent/10" onMouseDown={(e) => e.preventDefault()} onClick={() => add(q)}>{t('workflow.specialists.chips.addCustom', { value: q.trim() })}</button></li>}
          </ul>
        )}
      </div>
      {help && <span className="text-xs text-hud-muted">{help}</span>}
    </div>
  );
}
