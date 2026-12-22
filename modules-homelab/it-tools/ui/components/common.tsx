import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, Button, Icon, inputClass } from '@ologicos/sdk';
import { ToolError } from '../lib/cidr';

async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* HTTP simple : pas d'API Clipboard */ }
  const ta = document.createElement('textarea');
  ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  try { return document.execCommand('copy'); } catch { return false; } finally { ta.remove(); }
}

export function CopyButton({ text, label }: { text: string; label?: string }) {
  const { t } = useTranslation('mod:it-tools');
  const [state, setState] = useState<'idle' | 'ok' | 'fail'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    setState((await copyText(text)) ? 'ok' : 'fail');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState('idle'), 1500);
  };
  return (
    <Button onClick={() => void copy()} disabled={!text} className="!px-2 !py-1 !text-xs">
      <Icon name={state === 'ok' ? 'check' : state === 'fail' ? 'alert' : 'copy'} size={13} />
      <span aria-live="polite">{state === 'ok' ? t('common.copied') : state === 'fail' ? t('common.copyFailed') : (label ?? t('common.copy'))}</span>
    </Button>
  );
}

export function Field({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-xs text-hud-muted">
      <span>{label}</span>
      {children}
    </label>
  );
}

export function Area({ label, value, onChange, rows = 8, placeholder }: { label: string; value: string; onChange: (v: string) => void; rows?: number; placeholder?: string }) {
  return (
    <Field label={label}>
      <textarea className={`${inputClass} resize-y font-mono`} rows={rows} value={value} placeholder={placeholder} spellCheck={false} autoComplete="off" onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}

export function Output({ label, value }: { label: string; value: string }) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <span id={id} className="text-xs text-hud-muted">{label}</span>
        <CopyButton text={value} />
      </div>
      <pre aria-labelledby={id} className="max-h-80 min-h-10 overflow-auto whitespace-pre-wrap break-all rounded-md border border-hud-border bg-hud-bg/40 p-2 font-mono text-xs text-hud-text">{value}</pre>
    </div>
  );
}

/** Lignes clé / valeur, chacune copiable. */
export function Rows({ rows }: { rows: [label: ReactNode, value: string][] }) {
  return (
    <dl className="divide-y divide-hud-border rounded-md border border-hud-border bg-hud-bg/40">
      {rows.map(([label, value], i) => (
        <div key={i} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2.5 py-1.5">
          <dt className="w-44 shrink-0 text-xs text-hud-muted">{label}</dt>
          <dd className="min-w-0 flex-1 break-all font-mono text-xs text-hud-text">{value}</dd>
          <CopyButton text={value} />
        </div>
      ))}
    </dl>
  );
}

export function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1">
      {options.map((o) => (
        <Button key={o.value} variant={o.value === value ? 'primary' : 'ghost'} aria-pressed={o.value === value} className="!px-2.5 !py-1 !text-xs" onClick={() => onChange(o.value)}>{o.label}</Button>
      ))}
    </div>
  );
}

export function ErrorBox({ children }: { children: ReactNode }) {
  if (!children) return null;
  return <p role="alert" className="whitespace-pre-wrap break-words rounded-md border border-hud-danger/50 bg-hud-danger/10 px-2.5 py-1.5 text-xs text-hud-danger">{children}</p>;
}

export function Note({ children }: { children: ReactNode }) {
  return <p className="text-xs text-hud-muted">{children}</p>;
}

/** Message traduit pour une ToolError (calcul local) ou une ApiError (code générique du backend). */
export function useErrorText() {
  const { t } = useTranslation('mod:it-tools');
  return (e: unknown): string => {
    if (e instanceof ToolError) return [t(`errors.${e.key}`, { detail: e.detail }), ['invalidJson', 'invalidYaml', 'invalidXml', 'invalidCron', 'conversionFailed'].includes(e.key) ? e.detail : ''].filter(Boolean).join('\n');
    if (e instanceof ApiError) {
      if (e.status === 403) return t('errors.forbidden');
      if (e.status === 429) return t('errors.rateLimited');
      const code = String(e.body.error ?? e.code ?? '');
      if (['INVALID_TARGET', 'TIMEOUT', 'DNS', 'TLS', 'CONNECT'].includes(code)) return t(`errors.api.${code}`);
      if (e.status === 400) return t('errors.api.BAD_REQUEST');
    }
    return t('errors.unexpected');
  };
}

/** Calcul synchrone → résultat ou erreur, sans try/catch dans chaque outil. */
export function attempt<T>(fn: () => T): { value: T; error: null } | { value: null; error: unknown } {
  try { return { value: fn(), error: null }; } catch (error) { return { value: null, error }; }
}
