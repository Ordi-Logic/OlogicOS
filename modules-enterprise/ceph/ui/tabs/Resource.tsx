import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass } from '@ologicos/sdk';
import { useAction, useResource } from '../useCeph';

type Row = Record<string, unknown>;
export interface Column { key: string; label: string }
export interface RowAction {
  id: string; label: string; action: string;
  /** Corps de la requête construit depuis la ligne. */
  body: (row: Row) => Record<string, unknown>;
  /** Si défini : la valeur à retaper pour confirmer (champ `confirm` envoyé). */
  confirm?: (row: Row) => string;
}

const cell = (v: unknown): string => {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'boolean') return v ? '✓' : '✗';
  if (typeof v === 'object') return Array.isArray(v) ? v.map(cell).join(', ') : JSON.stringify(v).slice(0, 80);
  return String(v);
};

/** Tableau générique d'une ressource Ceph avec actions par ligne (réservées aux opérateurs, hors lecture seule). */
export default function Resource({ instanceId, resource, columns, rowKey, actions = [], canWrite }: {
  instanceId: string; resource: string; columns: Column[]; rowKey: string; actions?: RowAction[]; canWrite: boolean;
}) {
  const { t } = useTranslation('mod:ceph');
  const { items, error, reload } = useResource(instanceId, resource);
  const act = useAction(instanceId, () => { setPending(null); setTyped(''); void reload(); });
  const [pending, setPending] = useState<{ row: Row; a: RowAction } | null>(null);
  const [typed, setTyped] = useState('');

  if (error) return <p role="alert" className="text-sm text-hud-danger">{t(`errors.${error}`, { defaultValue: t('loadError') })}</p>;
  if (!items) return <p className="text-sm text-hud-muted">{t('loading')}</p>;
  if (!items.length) return <p className="text-sm text-hud-muted">{t('empty')}</p>;

  const fire = (row: Row, a: RowAction) => {
    if (a.confirm) { setPending({ row, a }); setTyped(''); return; }
    void act.run(a.action, a.body(row));
  };
  return (
    <div className="flex flex-col gap-2">
      {act.error && <p role="alert" className="text-sm text-hud-danger">{t(`errors.${act.error}`, { defaultValue: t('errors.error') })}</p>}
      <table className="w-full text-left text-sm" data-testid={`ceph-table-${resource}`}>
        <thead><tr className="text-hud-muted">{columns.map((c) => <th key={c.key} className="px-2 py-1 font-normal">{t(c.label)}</th>)}{actions.length > 0 && <th />}</tr></thead>
        <tbody>
          {(items as Row[]).map((row, i) => (
            <tr key={String(row[rowKey] ?? i)} className="border-t border-hud-border">
              {columns.map((c) => <td key={c.key} className="px-2 py-1">{cell(row[c.key])}</td>)}
              {actions.length > 0 && (
                <td className="flex gap-1 px-2 py-1">
                  {actions.map((a) => <Button key={a.id} disabled={!canWrite || act.busy} onClick={() => fire(row, a)}>{t(a.label)}</Button>)}
                </td>)}
            </tr>))}
        </tbody>
      </table>
      {pending?.a.confirm && (
        <form className="flex items-center gap-2 border border-hud-warn p-2" onSubmit={(e) => { e.preventDefault(); void act.run(pending.a.action, { ...pending.a.body(pending.row), confirm: typed }); }}>
          <span className="text-sm text-hud-warn">{t('confirm.type', { name: pending.a.confirm(pending.row) })}</span>
          <input className={inputClass} value={typed} onChange={(e) => setTyped(e.target.value)} aria-label={t('confirm.label')} />
          <Button type="submit" disabled={typed !== pending.a.confirm(pending.row) || act.busy}>{t('confirm.ok')}</Button>
          <Button type="button" onClick={() => setPending(null)}>{t('cancel')}</Button>
        </form>)}
    </div>
  );
}
