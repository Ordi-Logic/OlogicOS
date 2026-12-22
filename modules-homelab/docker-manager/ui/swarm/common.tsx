import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import ConfirmDialog from '../components/ConfirmDialog';
import { inputClass } from '@ologicos/sdk';

/** Confirmation destructive : le nom exact doit être retapé (`expected`). */
export function TypeConfirm({ title, warning, expected, confirmLabel, busy, error, onCancel, onConfirm, children }: {
  title: string; warning?: string; expected: string; confirmLabel: string; busy?: boolean; error?: string; onCancel: () => void; onConfirm: (typed: string) => void; children?: ReactNode;
}) {
  const { t } = useTranslation('mod:docker-manager');
  const [typed, setTyped] = useState('');
  return (
    <ConfirmDialog title={title} warning={warning} confirmLabel={confirmLabel} busy={busy} disabled={typed !== expected} error={error} onCancel={onCancel} onConfirm={() => onConfirm(typed)}>
      {children}
      <label className="mb-3 flex flex-col gap-1 text-sm">{t('swarm.typeName', { name: expected })}
        <input data-testid="sw-confirm-input" value={typed} onChange={(e) => setTyped(e.target.value)} className={inputClass} autoComplete="off" />
      </label>
    </ConfirmDialog>
  );
}

export const badge = 'rounded border border-current px-1.5 py-0.5 text-xs';
export const row = 'flex flex-wrap items-center gap-2 rounded border border-hud-border px-3 py-1.5 text-sm';
export const toneOf = (ok: boolean | null) => (ok === null ? 'text-hud-muted' : ok ? 'text-hud-ok' : 'text-hud-danger');
