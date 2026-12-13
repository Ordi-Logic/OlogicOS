import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, HudPanel, inputClass, useInstances } from '@ologicos/sdk';
import { base, del, errText, MODULE, post, put, useAction, type Rewrite, type SyncResult } from '../useAdguard';
import ConfirmDialog from '../components/ConfirmDialog';

const qs = (r: { domain: string; answer: string }) => new URLSearchParams({ domain: r.domain, answer: r.answer }).toString();
type Pending = { kind: 'delete'; row: Rewrite } | { kind: 'syncAll' };

export default function Rewrites({ instanceId, canAct }: { instanceId: string; canAct: boolean }) {
  const { t } = useTranslation('mod:adguard-home');
  const { data: all = [] } = useInstances(MODULE);
  const others = all.filter((i) => i.enabled && i.id !== instanceId);
  const [rows, setRows] = useState<Rewrite[] | null>(null);
  const [form, setForm] = useState({ domain: '', answer: '' });
  const [replicate, setReplicate] = useState(false);
  const [edit, setEdit] = useState<{ from: Rewrite; domain: string; answer: string } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [report, setReport] = useState<{ name: string; results: SyncResult[] }[] | null>(null);
  const { run, busy, error } = useAction();

  const load = useCallback(async () => {
    try { setRows((await apiFetch<{ rewrites: Rewrite[] }>(`${base(instanceId)}/rewrites`)).rewrites); } catch { setRows([]); }
  }, [instanceId]);
  useEffect(() => { setRows(null); void load(); }, [load]);

  const sync = async (entries: { domain: string; answer: string }[]) => {
    const targetIds = others.map((i) => i.id);
    if (!targetIds.length) return;
    const reps: { name: string; results: SyncResult[] }[] = [];
    for (const e of entries) {
      const r = await post<{ results: SyncResult[] }>(`/api/modules/${MODULE}/rewrites/sync`, { ...e, targetIds, mode: 'upsert' });
      reps.push({ name: `${e.domain} → ${e.answer}`, results: r.results });
    }
    setReport(reps);
  };

  const add = async (ev: FormEvent) => {
    ev.preventDefault();
    const entry = { domain: form.domain.trim(), answer: form.answer.trim() };
    const ok = await run(async () => { await post(`${base(instanceId)}/rewrites`, entry); if (replicate) await sync([entry]); return true; });
    if (ok) { setForm({ domain: '', answer: '' }); await load(); }
  };
  const save = async () => {
    if (!edit) return;
    const update = { domain: edit.domain.trim(), answer: edit.answer.trim() };
    const ok = await run(async () => { await put(`${base(instanceId)}/rewrites`, { target: { domain: edit.from.domain, answer: edit.from.answer }, update }); return true; });
    if (ok) { setEdit(null); await load(); }
  };
  const confirm = async () => {
    if (!pending) return;
    const p = pending;
    await run(async () => {
      if (p.kind === 'delete') await del(`${base(instanceId)}/rewrites?${qs(p.row)}`);
      else await sync((rows ?? []).map(({ domain, answer }) => ({ domain, answer })));
    });
    setPending(null); await load();
  };

  return (
    <div className="flex flex-col gap-4" data-testid="adguard-rewrites">
      {canAct && (
        <HudPanel title={t('rewrites.add')}>
          <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => void add(e)}>
            <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm"><span className="hud-label">{t('rewrites.domain')}</span><input className={inputClass} value={form.domain} onChange={(e) => setForm({ ...form, domain: e.target.value })} placeholder="*.homelab.local" required /></label>
            <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm"><span className="hud-label">{t('rewrites.answer')}</span><input className={inputClass} value={form.answer} onChange={(e) => setForm({ ...form, answer: e.target.value })} placeholder="192.168.10.20" required /></label>
            {others.length > 0 && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={replicate} onChange={(e) => setReplicate(e.target.checked)} />{t('rewrites.replicate', { count: others.length })}</label>}
            <Button type="submit" variant="primary" disabled={busy || !form.domain.trim() || !form.answer.trim()}>{t('rewrites.addBtn')}</Button>
          </form>
        </HudPanel>)}
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      <HudPanel title={t('rewrites.title')} actions={canAct && others.length > 0 && rows?.length ? <Button disabled={busy} onClick={() => setPending({ kind: 'syncAll' })}>{t('rewrites.syncAll')}</Button> : undefined}>
        {rows === null ? <p className="text-sm text-hud-muted">{t('loading')}</p> : rows.length === 0 ? <p className="text-sm text-hud-muted">{t('rewrites.empty')}</p> : (
          <table className="w-full text-left text-sm">
            <thead className="hud-label"><tr><th className="p-1">{t('rewrites.domain')}</th><th className="p-1">{t('rewrites.answer')}</th>{canAct && <th className="p-1" />}</tr></thead>
            <tbody>
              {rows.map((r) => {
                const editing = edit && edit.from.domain === r.domain && edit.from.answer === r.answer;
                return (
                  <tr key={`${r.domain}|${r.answer}`} className="border-t border-hud-border/50" data-testid="adguard-rewrite-row">
                    <td className="p-1">{editing ? <input className={inputClass} aria-label={t('rewrites.domain')} value={edit.domain} onChange={(e) => setEdit({ ...edit, domain: e.target.value })} /> : r.domain}</td>
                    <td className="p-1">{editing ? <input className={inputClass} aria-label={t('rewrites.answer')} value={edit.answer} onChange={(e) => setEdit({ ...edit, answer: e.target.value })} /> : r.answer}</td>
                    {canAct && (
                      <td className="whitespace-nowrap p-1 text-right">
                        {editing ? (<><Button disabled={busy} onClick={() => void save()}>{t('save')}</Button><Button onClick={() => setEdit(null)}>{t('cancel')}</Button></>) : (
                          <>
                            <Button onClick={() => setEdit({ from: r, domain: r.domain, answer: r.answer })}>{t('rewrites.edit')}</Button>
                            {others.length > 0 && <Button disabled={busy} onClick={() => void run(() => sync([{ domain: r.domain, answer: r.answer }]))}>{t('rewrites.replicateOne')}</Button>}
                            <Button onClick={() => setPending({ kind: 'delete', row: r })}>{t('rewrites.delete')}</Button>
                          </>)}
                      </td>)}
                  </tr>);
              })}
            </tbody>
          </table>)}
      </HudPanel>
      {report && (
        <HudPanel title={t('rewrites.report')} actions={<Button onClick={() => setReport(null)}>{t('close')}</Button>}>
          <ul className="flex flex-col gap-2 text-sm" data-testid="adguard-sync-report">
            {report.map((rep) => (
              <li key={rep.name}><span className="text-hud-muted">{rep.name}</span>
                <ul className="ml-4">{rep.results.map((x) => <li key={x.instanceId} className={x.ok ? 'text-hud-ok' : 'text-hud-danger'}>{x.name ?? x.instanceId} — {x.ok ? (x.changed ? t('rewrites.synced') : t('rewrites.unchanged')) : errText(t, x.code ?? 'error')}</li>)}</ul>
              </li>))}
          </ul>
        </HudPanel>)}
      {pending && (
        <ConfirmDialog title={t(pending.kind === 'delete' ? 'rewrites.confirmDelete' : 'rewrites.confirmSync')} busy={busy}
          warning={pending.kind === 'delete' ? t('rewrites.confirmDeleteText', { domain: pending.row.domain, answer: pending.row.answer }) : t('rewrites.confirmSyncText', { count: others.length })}
          confirmLabel={t(pending.kind === 'delete' ? 'rewrites.delete' : 'rewrites.syncAll')} onConfirm={() => void confirm()} onCancel={() => setPending(null)} />)}
    </div>
  );
}
