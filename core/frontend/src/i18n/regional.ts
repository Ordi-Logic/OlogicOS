import { useAuth } from '../auth/session';
import type { User } from '../types';

/**
 * Réglages régionaux de l'utilisateur (« Mon profil ») appliqués à TOUT l'affichage des dates :
 * `Date.prototype.toLocale{,Date,Time}String` reçoit le fuseau et les formats de l'utilisateur par défaut.
 * Les modules (qui n'importent que le SDK) en profitent sans modification ; un appelant qui passe explicitement
 * `timeZone`, `hour12`/`hourCycle` ou `dateStyle`/`timeStyle` garde la main.
 */
export type DateFormat = NonNullable<User['dateFormat']>;
export type TimeFormat = NonNullable<User['timeFormat']>;
export interface Regional { timeZone?: string; dateFormat: DateFormat; timeFormat: TimeFormat }

type Kind = 'string' | 'date' | 'time';
type Fn = (this: Date, locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) => string;

const originals: Record<Kind, Fn> = {
  string: Date.prototype.toLocaleString, date: Date.prototype.toLocaleDateString, time: Date.prototype.toLocaleTimeString,
};
let installed = false;

export const currentRegional = (): Regional => {
  const u = useAuth.getState().user;
  return { timeZone: u?.timezone || undefined, dateFormat: u?.dateFormat ?? 'auto', timeFormat: u?.timeFormat ?? 'auto' };
};

const COMPONENT_KEYS = ['weekday', 'era', 'year', 'month', 'day', 'dayPeriod', 'hour', 'minute', 'second', 'fractionalSecondDigits', 'timeZoneName', 'dateStyle', 'timeStyle'] as const;
const hasComponents = (o: Intl.DateTimeFormatOptions) => COMPONENT_KEYS.some((k) => (o as Record<string, unknown>)[k] !== undefined);

/** Parties numériques de la date dans le fuseau demandé (indépendant de la langue). */
function parts(d: Date, timeZone?: string) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(d);
  const g = (t: string) => f.find((p) => p.type === t)?.value ?? '';
  return { Y: g('year'), M: g('month'), D: g('day'), h: Number(g('hour')), m: g('minute'), s: g('second') };
}

const datePart = (p: ReturnType<typeof parts>, f: DateFormat) => (f === 'dmy' ? `${p.D}/${p.M}/${p.Y}` : f === 'mdy' ? `${p.M}/${p.D}/${p.Y}` : `${p.Y}-${p.M}-${p.D}`);
const timePart = (p: ReturnType<typeof parts>, f: TimeFormat, seconds: boolean) => {
  const ss = seconds ? `:${p.s}` : '';
  return f === '12h' ? `${p.h % 12 || 12}:${p.m}${ss} ${p.h < 12 ? 'AM' : 'PM'}` : `${String(p.h).padStart(2, '0')}:${p.m}${ss}`;
};

/** Formate une date selon des réglages régionaux (aperçu du profil et appels sans option). */
export function formatRegional(d: Date, locale: string, r: Regional, kind: Kind = 'string', seconds = false): string {
  const base = (k: Kind) => originals[k].call(d, locale, { timeZone: r.timeZone });
  if (r.dateFormat === 'auto' && r.timeFormat === 'auto') return base(kind);
  const p = parts(d, r.timeZone);
  const date = r.dateFormat === 'auto' ? base('date') : datePart(p, r.dateFormat);
  const time = r.timeFormat === 'auto' ? base('time') : timePart(p, r.timeFormat, seconds);
  return kind === 'date' ? date : kind === 'time' ? time : `${date} ${time}`;
}

function wrap(kind: Kind): Fn {
  return function (this: Date, locales, options) {
    try {
      if (Number.isNaN(this.getTime())) return originals[kind].call(this, locales, options);
      const r = currentRegional();
      if (!r.timeZone && r.dateFormat === 'auto' && r.timeFormat === 'auto') return originals[kind].call(this, locales, options);
      const loc = typeof locales === 'string' ? locales : (Array.isArray(locales) ? locales[0] : undefined) ?? 'fr';
      if (options === undefined) return formatRegional(this, loc, r, kind, true);
      const o: Intl.DateTimeFormatOptions = { ...options };
      if (o.timeZone === undefined && r.timeZone) o.timeZone = r.timeZone;
      const wantsTime = kind !== 'date' && (o.hour !== undefined || o.timeStyle !== undefined || !hasComponents(o));
      if (wantsTime && r.timeFormat !== 'auto' && o.hour12 === undefined && o.hourCycle === undefined) o.hourCycle = r.timeFormat === '12h' ? 'h12' : 'h23';
      return originals[kind].call(this, locales, o);
    } catch {
      return originals[kind].call(this, locales, options);
    }
  };
}

/** À appeler une fois au démarrage (idempotent). Lit les réglages à chaque appel : aucun abonnement nécessaire. */
export function installRegionalFormats(): void {
  if (installed) return;
  installed = true;
  Date.prototype.toLocaleString = wrap('string');
  Date.prototype.toLocaleDateString = wrap('date');
  Date.prototype.toLocaleTimeString = wrap('time');
}

/** Retire l'installation (tests). */
export function uninstallRegionalFormats(): void {
  if (!installed) return;
  installed = false;
  Date.prototype.toLocaleString = originals.string; Date.prototype.toLocaleDateString = originals.date; Date.prototype.toLocaleTimeString = originals.time;
}
