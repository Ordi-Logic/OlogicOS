import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, HudPanel } from '@ologicos/sdk';
import { base, del, errText, post, put, useAction, useLive } from '../useOpnsense';
import { COLS, FIELDS, lkList, type Col, type Lookups, type Values } from '../proxyFields';
import EntityDrawer from './EntityDrawer';

type Row = Record<string, unknown> & { uuid: string; enabled?: boolean };
export type { Row };
export interface PanelProps {
  instanceId: string; plugin: 'acme' | 'haproxy' | 'nginx'; seg: string; listKey: string; title: string; canAct: boolean;
  lookups: Lookups | null; onMutated: () => void; toggle?: boolean; cols?: Col[]; header?: ReactNode; rowExtra?: (row: Row) => ReactNode;
  /** Rendu personnalisé d'une cellule (ex. certificats ACME : barre d'expiration) ; `undefined` = rendu par défaut. */
  cellRender?: (row: Row, col: Col) => ReactNode | undefined; createVia?: string;
}

/** Liste + Ajouter / Éditer / Cloner / Supprimer d'une entité de plugin ; le serveur valide, l'UI affiche les erreurs par champ. */
export default function EntityPanel({ instanceId, plugin, seg, listKey, title, canAct, lookups, onMutated, toggle, cols, header, rowExtra, cellRender, createVia }: PanelProps) {
  const { t } = useTranslation('mod:opnsense');
  const key = `${plugin}/${seg}`;
  const list = useLive<Record<string, Row[]>>(instanceId, `/${key}`);
  const act = useAction();
  const [form, setForm] = useState<{ uuid: string | null; initial?: Values } | null>(null);
  const [confirm, setConfirm] = useState<Row | null>(null);
  const url = `${base(instanceId)}/${key}`;
  const rows = list.data?.[listKey] ?? [];
  const columns = cols ?? COLS[key] ?? [];
  const after = () => { list.reload(); onMutated(); };
  const nameOf = (r: Row) => String([r.name, r.description, r.commonName, Array.isArray(r.serverNames) ? r.serverNames.join(',') : null, r.address, r.path].find((x) => typeof x === 'string' && x !== '') ?? r.uuid.slice(0, 8));
  const names = (lk?: string) => new Map(lkList(lookups, lk).map((i) => [i.uuid, i.name]));

  const cell = (r: Row, c: Col) => {
    const raw = r[c.key];
    const m = names(c.lookup);
    const one = (x: unknown) => (m.get(String(x)) ?? String(x));
    if (c.render === 'bool' || typeof raw === 'boolean') return raw ? t('yes') : t('no');
    if (Array.isArray(raw)) return raw.length ? raw.map(one).join(', ') : '—';
    return raw === null || raw === undefined || raw === '' ? '—' : one(raw);
  };

  const openEdit = (r: Row) => void act.run(async () => {
    const d = await apiFetch<{ values: Values }>(`${url}/${r.uuid}`);
    setForm({ uuid: r.uuid, initial: d.values });
  });
  const save = (payload: Values) => void act.run(async () => {
    if (form?.uuid) await put(`${url}/${form.uuid}`, payload);
    else await post(createVia ? `${url}/${createVia}` : url, payload);
    setForm(null); after();
  }, 'crud.saved');
  const fields = FIELDS[key] ?? [];

  return (
    <HudPanel title={title} actions={<div className="flex gap-2">{header}{canAct && <Button disabled={act.busy} onClick={() => { act.reset(); setForm({ uuid: null }); }}>{t('crud.add')}</Button>}</div>}>
      {!form && act.error && <p role="alert" className="mb-2 text-sm text-hud-danger" data-testid={`opnsense-${plugin}-crud-error`}>{act.error === 'IN_USE' ? t('crud.inUse') : t('actionError', { code: errText(t, act.error) })}</p>}
      {act.done && !form && <p role="status" className="mb-2 text-sm text-hud-ok">{t(act.done)}</p>}
      {list.error ? <p role="alert" className="text-sm text-hud-danger">{errText(t, list.error)}</p>
        : rows.length === 0 ? <p className="text-sm text-hud-muted">{list.loading ? t('loading') : t('none')}</p> : (
          <div className="overflow-auto"><table className="w-full text-left text-sm">
            <thead><tr className="hud-label">{toggle && <th className="py-1 font-normal">{t('haproxy.enabled')}</th>}{columns.map((c) => <th key={c.key} className="font-normal">{t(`fields.${c.key}`, { defaultValue: c.key })}</th>)}<th /></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.uuid} className="border-t border-hud-border/50 align-top" data-testid={`opnsense-row-${plugin}-${seg}`}>
                {toggle && <td className="py-1"><input type="checkbox" checked={r.enabled !== false} disabled={!canAct || act.busy} aria-label={t('crud.toggle', { name: nameOf(r) })}
                  onChange={() => void act.run(async () => { await post(`${url}/${r.uuid}/toggle`, { enabled: r.enabled === false }); after(); }, 'crud.pending')} /></td>}
                {columns.map((c) => <td key={c.key} className={`py-1 pr-3 ${c.mono ? 'font-mono text-xs' : ''} ${c.render === 'list' ? 'text-xs text-hud-muted' : ''}`}>{cellRender?.(r, c) ?? cell(r, c)}</td>)}
                <td className="whitespace-nowrap text-right">{canAct && <span className="flex justify-end gap-1">{rowExtra?.(r)}
                  <Button className="!px-2 !py-0.5 text-xs" disabled={act.busy} aria-label={t('crud.editName', { name: nameOf(r) })} onClick={() => openEdit(r)}>{t('edit')}</Button>
                  <Button className="!px-2 !py-0.5 text-xs" disabled={act.busy} aria-label={t('crud.cloneName', { name: nameOf(r) })} onClick={() => void act.run(async () => { await post(`${url}/${r.uuid}/clone`); after(); }, 'crud.cloned')}>{t('crud.clone')}</Button>
                  <Button className="!px-2 !py-0.5 text-xs" disabled={act.busy} aria-label={t('crud.deleteName', { name: nameOf(r) })} onClick={() => setConfirm(r)}>{t('crud.delete')}</Button></span>}</td>
              </tr>))}</tbody></table></div>)}
      {form && (
        <EntityDrawer title={t(form.uuid ? 'crud.editTitle' : 'crud.addTitle', { what: title })} fields={fields} lookups={lookups} initial={form.initial} edit={!!form.uuid}
          busy={act.busy} error={act.error} details={act.details} onSave={save} onCancel={() => { act.reset(); setForm(null); }} />)}
      {confirm && (
        <div role="dialog" aria-modal="true" aria-label={t('crud.confirmTitle')} className="fixed inset-0 z-50 flex items-center justify-center bg-hud-bg/70 p-4">
          <div className="w-full max-w-md rounded-md border border-hud-danger bg-hud-surface p-4 shadow-hud-glow">
            <h3 className="mb-2 text-hud-danger">{t('crud.confirmTitle')}</h3>
            <p className="mb-4 text-sm">{t('crud.confirmDelete', { name: nameOf(confirm) })}</p>
            <div className="flex justify-end gap-2"><Button onClick={() => setConfirm(null)}>{t('cancel')}</Button>
              <Button variant="primary" disabled={act.busy} onClick={() => { const r = confirm; setConfirm(null); void act.run(async () => { await del(`${url}/${r.uuid}`); after(); }, 'crud.deleted'); }}>{t('crud.delete')}</Button></div>
          </div>
        </div>)}
    </HudPanel>
  );
}
