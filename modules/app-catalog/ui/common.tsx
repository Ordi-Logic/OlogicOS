import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { NS } from './api';

export const useT = () => useTranslation(NS);
/** Texte d'un code d'erreur du serveur, avec repli générique (jamais de message interne). */
export function useErrText() {
  const { t } = useT();
  return (code: string | null | undefined) => t(`errors.${code}`, { defaultValue: t('errors.generic') });
}
export const Field = ({ label, hint, children, className = '' }: { label: string; hint?: string; children: ReactNode; className?: string }) => (
  <label className={`flex flex-col gap-1 ${className}`}><span className="hud-label">{label}</span>{children}{hint && <span className="text-xs text-hud-muted">{hint}</span>}</label>
);
export const Alert = ({ children, tone = 'danger' }: { children: ReactNode; tone?: 'danger' | 'warn' }) => (
  <p role={tone === 'danger' ? 'alert' : 'note'} className={`rounded-md border p-2 text-xs ${tone === 'danger' ? 'border-hud-danger/60 bg-hud-danger/10 text-hud-danger' : 'border-hud-warn/60 bg-hud-warn/10 text-hud-warn'}`}>{children}</p>
);
export const Badge = ({ children, tone = 'muted' }: { children: ReactNode; tone?: 'muted' | 'ok' | 'warn' | 'accent' }) => (
  <span className={`rounded border px-1.5 py-0.5 text-[0.7rem] leading-none ${{ muted: 'border-hud-border text-hud-muted', ok: 'border-hud-ok/60 text-hud-ok', warn: 'border-hud-warn/60 text-hud-warn', accent: 'border-hud-accent/60 text-hud-primary' }[tone]}`}>{children}</span>
);
export const Check = ({ label, checked, onChange, disabled, hint }: { label: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; hint?: string }) => (
  <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /><span>{label}{hint && <span className="block text-xs text-hud-muted">{hint}</span>}</span></label>
);
