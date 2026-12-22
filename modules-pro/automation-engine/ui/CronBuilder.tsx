import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, inputClass } from '@ologicos/sdk';
import { B } from './api';

type Mode = 'minutes' | 'hourly' | 'daily' | 'weekly' | 'monthly' | 'custom';
interface State { mode: Mode; every: number; minute: number; time: string; days: number[]; dom: number }
const MODES: Mode[] = ['minutes', 'hourly', 'daily', 'weekly', 'monthly', 'custom'];
const EVERY = [1, 2, 5, 10, 15, 20, 30];
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0]; // lundi → dimanche
const pad = (n: number) => String(n).padStart(2, '0');
const DEFAULT: State = { mode: 'daily', every: 15, minute: 0, time: '03:00', days: [1], dom: 1 };

const parseDays = (s: string): number[] | null => {
  const out = new Set<number>();
  for (const part of s.split(',')) {
    const m = /^([0-7])(?:-([0-7]))?$/.exec(part);
    if (!m) return null;
    const a = Number(m[1]); const b = m[2] === undefined ? a : Number(m[2]);
    if (a > b) return null;
    for (let d = a; d <= b; d++) out.add(d === 7 ? 0 : d);
  }
  return [...out];
};

/** Expression → réglages du formulaire ; `custom` si elle ne correspond à aucun modèle simple (aucune perte : elle est conservée telle quelle). */
export function parseCronState(expr: string): State {
  const e = expr.trim().replace(/\s+/g, ' ');
  let m: RegExpExecArray | null;
  if ((m = /^\*\/(\d{1,2}) \* \* \* \*$/.exec(e)) && EVERY.includes(Number(m[1]))) return { ...DEFAULT, mode: 'minutes', every: Number(m[1]) };
  if (e === '* * * * *') return { ...DEFAULT, mode: 'minutes', every: 1 };
  if ((m = /^(\d{1,2}) \* \* \* \*$/.exec(e)) && Number(m[1]) < 60) return { ...DEFAULT, mode: 'hourly', minute: Number(m[1]) };
  if ((m = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(e)) && Number(m[1]) < 60 && Number(m[2]) < 24) return { ...DEFAULT, mode: 'daily', time: `${pad(Number(m[2]))}:${pad(Number(m[1]))}` };
  if ((m = /^(\d{1,2}) (\d{1,2}) \* \* ([0-7,-]+)$/.exec(e)) && Number(m[1]) < 60 && Number(m[2]) < 24) {
    const days = parseDays(m[3]);
    if (days?.length) return { ...DEFAULT, mode: 'weekly', time: `${pad(Number(m[2]))}:${pad(Number(m[1]))}`, days };
  }
  if ((m = /^(\d{1,2}) (\d{1,2}) (\d{1,2}) \* \*$/.exec(e)) && Number(m[1]) < 60 && Number(m[2]) < 24 && Number(m[3]) >= 1 && Number(m[3]) <= 31) {
    return { ...DEFAULT, mode: 'monthly', time: `${pad(Number(m[2]))}:${pad(Number(m[1]))}`, dom: Number(m[3]) };
  }
  return { ...DEFAULT, mode: 'custom' };
}

/** Réglages → expression cron à 5 champs (heure du serveur). */
export function buildCron(s: State): string {
  const [h = '0', mi = '0'] = s.time.split(':');
  const hh = Number(h) || 0; const mm = Number(mi) || 0;
  switch (s.mode) {
    case 'minutes': return s.every === 1 ? '* * * * *' : `*/${s.every} * * * *`;
    case 'hourly': return `${s.minute} * * * *`;
    case 'daily': return `${mm} ${hh} * * *`;
    case 'weekly': {
      const days = [...s.days].sort((a, b) => DAY_ORDER.indexOf(a) - DAY_ORDER.indexOf(b));
      return `${mm} ${hh} * * ${days.length ? days.join(',') : '1'}`;
    }
    case 'monthly': return `${mm} ${hh} ${s.dom} * *`;
    default: return '';
  }
}

interface Preview { next: string[]; timezone: string }

/** Générateur de planification : l'utilisateur choisit une fréquence ; l'expression cron est produite, expliquée et prévisualisée. */
export default function CronBuilder({ value, onChange }: { value: string; onChange: (cron: string) => void }) {
  const { t, i18n } = useTranslation('mod:automation-engine');
  const [s, setS] = useState<State>(() => parseCronState(value));
  const [raw, setRaw] = useState(value);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [invalid, setInvalid] = useState(false);
  const lang = i18n.language?.startsWith('fr') ? 'fr' : 'en';
  const dayName = (d: number) => new Intl.DateTimeFormat(lang, { weekday: 'short' }).format(new Date(2024, 0, 7 + d)); // 7 janv. 2024 = dimanche

  // Resynchronise si la valeur change depuis l'extérieur (ex. chargement d'une règle).
  useEffect(() => { if (value !== raw) { setRaw(value); setS(parseCronState(value)); } }, [value]); // eslint-disable-line react-hooks/exhaustive-deps

  const apply = (next: State) => {
    setS(next);
    if (next.mode === 'custom') return;
    const c = buildCron(next); setRaw(c); onChange(c);
  };
  useEffect(() => {
    if (!raw.trim()) { setPreview(null); setInvalid(false); return undefined; }
    let off = false;
    const timer = setTimeout(() => {
      apiFetch<Preview & { cron: string }>(`${B}/cron/preview?cron=${encodeURIComponent(raw)}&count=5`)
        .then((r) => { if (!off) { setPreview(r); setInvalid(false); } })
        .catch(() => { if (!off) { setPreview(null); setInvalid(true); } });
    }, 250);
    return () => { off = true; clearTimeout(timer); };
  }, [raw]);

  const summary = useMemo(() => {
    const time = s.time;
    switch (s.mode) {
      case 'minutes': return t('cron.summary.minutes', { count: s.every });
      case 'hourly': return t('cron.summary.hourly', { minute: pad(s.minute) });
      case 'daily': return t('cron.summary.daily', { time });
      case 'weekly': return t('cron.summary.weekly', { days: DAY_ORDER.filter((d) => s.days.includes(d)).map(dayName).join(', '), time });
      case 'monthly': return t('cron.summary.monthly', { day: s.dom, time });
      default: return '';
    }
  }, [s, t, lang]); // eslint-disable-line react-hooks/exhaustive-deps
  const fmt = (iso: string) => new Date(iso).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' });
  const lbl = 'flex flex-col gap-1';

  return (
    <div className="flex flex-col gap-3 sm:col-span-2" data-testid="cron-builder">
      <div className="grid gap-3 sm:grid-cols-3">
        <label className={lbl}><span className="hud-label">{t('cron.frequency')}</span>
          <select className={inputClass} value={s.mode} data-testid="cron-mode" onChange={(e) => apply({ ...s, mode: e.target.value as Mode })}>
            {MODES.map((m) => <option key={m} value={m}>{t(`cron.mode.${m}`)}</option>)}
          </select>
        </label>
        {s.mode === 'minutes' && (
          <label className={lbl}><span className="hud-label">{t('cron.every')}</span>
            <select className={inputClass} value={s.every} onChange={(e) => apply({ ...s, every: Number(e.target.value) })}>{EVERY.map((n) => <option key={n} value={n}>{t('cron.minutesN', { count: n })}</option>)}</select>
          </label>
        )}
        {s.mode === 'hourly' && (
          <label className={lbl}><span className="hud-label">{t('cron.atMinute')}</span>
            <input className={inputClass} type="number" min={0} max={59} value={s.minute} onChange={(e) => apply({ ...s, minute: Math.min(59, Math.max(0, Number(e.target.value) || 0)) })} />
          </label>
        )}
        {(s.mode === 'daily' || s.mode === 'weekly' || s.mode === 'monthly') && (
          <label className={lbl}><span className="hud-label">{t('cron.atTime')}</span>
            <input className={inputClass} type="time" value={s.time} onChange={(e) => apply({ ...s, time: e.target.value || '00:00' })} />
          </label>
        )}
        {s.mode === 'monthly' && (
          <label className={lbl}><span className="hud-label">{t('cron.dayOfMonth')}</span>
            <input className={inputClass} type="number" min={1} max={31} value={s.dom} onChange={(e) => apply({ ...s, dom: Math.min(31, Math.max(1, Number(e.target.value) || 1)) })} />
          </label>
        )}
      </div>
      {s.mode === 'weekly' && (
        <div role="group" aria-label={t('cron.days')} className="flex flex-wrap gap-1">
          {DAY_ORDER.map((d) => (
            <button key={d} type="button" aria-pressed={s.days.includes(d)} data-testid={`cron-day-${d}`}
              onClick={() => apply({ ...s, days: s.days.includes(d) ? (s.days.length > 1 ? s.days.filter((x) => x !== d) : s.days) : [...s.days, d] })}
              className={`rounded border px-2 py-0.5 text-xs ${s.days.includes(d) ? 'border-hud-accent bg-hud-accent/20 text-hud-primary' : 'border-hud-border text-hud-muted hover:text-hud-text'}`}>{dayName(d)}</button>
          ))}
        </div>
      )}
      <label className={lbl}><span className="hud-label">{t('builder.cron')}</span>
        <input className={`${inputClass} font-mono`} value={raw} placeholder="0 3 * * *" spellCheck={false} data-testid="cron-raw" readOnly={s.mode !== 'custom'}
          aria-invalid={invalid} onChange={(e) => { setRaw(e.target.value); onChange(e.target.value); }} />
      </label>
      {s.mode !== 'custom' && <p className="text-sm text-hud-primary" data-testid="cron-summary">{summary}</p>}
      {s.mode === 'custom' && <p className="text-xs text-hud-muted">{t('builder.cronHint')}</p>}
      {invalid && <p role="alert" className="text-xs text-hud-danger">{t('cron.invalid')}</p>}
      {preview && !invalid && (
        <div data-testid="cron-preview">
          <p className="hud-label">{t('cron.nextRuns', { tz: preview.timezone })}</p>
          <ul className="text-xs text-hud-muted">{preview.next.map((n) => <li key={n}>{fmt(n)}</li>)}</ul>
        </div>
      )}
    </div>
  );
}
