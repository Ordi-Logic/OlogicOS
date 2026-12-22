import { useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, HudPanel, inputClass } from '@ologicos/sdk';
import { base, del, errText, patch, post, RECORD_TYPES, useAction, useResource, type DnsRecord } from '../useCloudflare';
import ConfirmDialog from '../components/ConfirmDialog';

const empty = { type: 'A', name: '', content: '', ttl: '1', proxied: false, priority: '10', comment: '' };
const PROXIABLE = new Set(['A', 'AAAA', 'CNAME']);
const NEEDS_PRIO = new Set(['MX', 'SRV']);

export default function Records({ instanceId, zone, canAct }: { instanceId: string; zone: string; canAct: boolean }) {
  const { t } = useTranslation('mod:cloudflare');
  const url = `${base(instanceId)}/zones/${encodeURIComponent(zone)}/records`;
  const { data, reload } = useResource<{ records: DnsRecord[] }>(url);
  const [filter, setFilter] = useState('');
  const [type, setType] = useState('');
  const [form, setForm] = useState(empty);
  const [edit, setEdit] = useState<{ row: DnsRecord; content: string; ttl: string; proxied: boolean } | null>(null);
  const [pending, setPending] = useState<DnsRecord | null>(null);
  const { run, busy, error } = useAction();

  const rows = useMemo(() => (data?.records ?? []).filter((r) => (!type || r.type === type) && (!filter || `${r.name} ${r.content}`.toLowerCase().includes(filter.toLowerCase()))), [data, filter, type]);

  const add = async (ev: FormEvent) => {
    ev.preventDefault();
    const body: Record<string, unknown> = { type: form.type, name: form.name.trim(), content: form.content.trim(), ttl: Number(form.ttl) || 1 };
    if (PROXIABLE.has(form.type)) body.proxied = form.proxied;
    if (NEEDS_PRIO.has(form.type)) body.priority = Number(form.priority);
    if (form.comment.trim()) body.comment = form.comment.trim();
    const ok = await run(async () => { await post(url, body); return true; });
    if (ok) { setForm(empty); reload(); }
  };
  const save = async () => {
    if (!edit) return;
    const body: Record<string, unknown> = { content: edit.content.trim(), ttl: Number(edit.ttl) || 1 };
    if (edit.row.proxiable) body.proxied = edit.proxied;
    const ok = await run(async () => { await patch(`${url}/${edit.row.id}`, body); return true; });
    if (ok) { setEdit(null); reload(); }
  };
  const toggleProxy = async (r: DnsRecord) => { if (await run(async () => { await patch(`${url}/${r.id}`, { proxied: !r.proxied }); return true; })) reload(); };
  const confirmDelete = async () => {
    if (!pending) return;
    const r = pending;
    await run(async () => { await del(`${url}/${r.id}`); return true; });
    setPending(null); reload();
  };

  return (
    <div className="flex flex-col gap-4" data-testid="cf-records">
      {canAct && (
        <HudPanel title={t('records.add')}>
          <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => void add(e)}>
            <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('records.type')}</span>
              <select className={inputClass} value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>{RECORD_TYPES.map((x) => <option key={x}>{x}</option>)}</select></label>
            <label className="flex min-w-40 flex-1 flex-col gap-1 text-sm"><span className="hud-label">{t('records.name')}</span><input className={inputClass} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="@ / nas" required /></label>
            <label className="flex min-w-48 flex-[2] flex-col gap-1 text-sm"><span className="hud-label">{t('records.content')}</span><input className={inputClass} value={form.content} onChange={(e) => setForm({ ...form, content: e.target.value })} required /></label>
            {NEEDS_PRIO.has(form.type) && <label className="flex w-24 flex-col gap-1 text-sm"><span className="hud-label">{t('records.priority')}</span><input className={inputClass} type="number" min={0} max={65535} value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })} /></label>}
            <label className="flex w-28 flex-col gap-1 text-sm"><span className="hud-label">{t('records.ttl')}</span><input className={inputClass} type="number" min={1} max={86400} value={form.ttl} onChange={(e) => setForm({ ...form, ttl: e.target.value })} title={t('records.ttlHelp')} /></label>
            {PROXIABLE.has(form.type) && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.proxied} onChange={(e) => setForm({ ...form, proxied: e.target.checked })} />{t('records.proxied')}</label>}
            <Button type="submit" variant="primary" disabled={busy || !form.name.trim() || !form.content.trim()}>{t('records.addBtn')}</Button>
          </form>
        </HudPanel>)}
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      <HudPanel title={t('records.title', { zone })}>
        <div className="mb-2 flex flex-wrap gap-2">
          <input className={`${inputClass} min-w-48 flex-1`} aria-label={t('records.search')} placeholder={t('records.search')} value={filter} onChange={(e) => setFilter(e.target.value)} />
          <select className={inputClass} aria-label={t('records.type')} value={type} onChange={(e) => setType(e.target.value)}><option value="">{t('records.allTypes')}</option>{RECORD_TYPES.map((x) => <option key={x}>{x}</option>)}</select>
        </div>
        {data === null ? <p className="text-sm text-hud-muted">{t('loading')}</p> : data === undefined ? <p role="alert" className="text-sm text-hud-danger">{t('loadError')}</p> : rows.length === 0 ? <p className="text-sm text-hud-muted">{t('records.empty')}</p> : (
          <div className="overflow-auto">
            <table className="w-full text-left text-sm">
              <thead className="hud-label"><tr><th className="p-1">{t('records.type')}</th><th className="p-1">{t('records.name')}</th><th className="p-1">{t('records.content')}</th><th className="p-1">{t('records.ttl')}</th><th className="p-1">{t('records.proxy')}</th>{canAct && <th className="p-1" />}</tr></thead>
              <tbody>
                {rows.map((r) => {
                  const editing = edit?.row.id === r.id;
                  return (
                    <tr key={r.id} className="border-t border-hud-border/50" data-testid="cf-record-row">
                      <td className="p-1 text-hud-primary">{r.type}</td>
                      <td className="max-w-56 truncate p-1" title={r.name}>{r.name}</td>
                      <td className="max-w-72 p-1">{editing ? <input className={inputClass} aria-label={t('records.content')} value={edit.content} onChange={(e) => setEdit({ ...edit, content: e.target.value })} /> : <span className="block truncate" title={r.content}>{r.priority !== undefined && r.type === 'MX' ? `${r.priority} ` : ''}{r.content}</span>}</td>
                      <td className="p-1 tabular-nums">{editing ? <input className={`${inputClass} w-20`} type="number" aria-label={t('records.ttl')} value={edit.ttl} onChange={(e) => setEdit({ ...edit, ttl: e.target.value })} /> : (r.ttl === 1 ? t('records.auto') : r.ttl)}</td>
                      <td className="p-1">{!r.proxiable ? <span className="text-hud-muted">—</span> : editing ? <input type="checkbox" aria-label={t('records.proxied')} checked={edit.proxied} onChange={(e) => setEdit({ ...edit, proxied: e.target.checked })} /> : (
                        <button type="button" role="switch" aria-checked={r.proxied} aria-label={`${t('records.proxied')} ${r.name}`} disabled={!canAct || busy} onClick={() => void toggleProxy(r)} className={r.proxied ? 'text-hud-ok' : 'text-hud-muted'}>{r.proxied ? t('records.on') : t('records.off')}</button>)}</td>
                      {canAct && (
                        <td className="whitespace-nowrap p-1 text-right">
                          {editing ? (<><Button disabled={busy} onClick={() => void save()}>{t('save')}</Button><Button onClick={() => setEdit(null)}>{t('cancel')}</Button></>) : (
                            <><Button onClick={() => setEdit({ row: r, content: r.content, ttl: String(r.ttl), proxied: r.proxied })}>{t('records.edit')}</Button><Button onClick={() => setPending(r)}>{t('records.delete')}</Button></>)}
                        </td>)}
                    </tr>);
                })}
              </tbody>
            </table>
          </div>)}
      </HudPanel>
      {pending && <ConfirmDialog title={t('records.confirmDelete')} warning={t('records.confirmDeleteText', { type: pending.type, name: pending.name })} confirmLabel={t('records.delete')} busy={busy} onConfirm={() => void confirmDelete()} onCancel={() => setPending(null)} />}
    </div>
  );
}
