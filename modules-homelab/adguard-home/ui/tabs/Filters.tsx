import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, HudPanel, inputClass } from '@ologicos/sdk';
import { base, errText, post, put, useAction, type FilterList } from '../useAdguard';
import ConfirmDialog from '../components/ConfirmDialog';

interface Service { id: string; name: string; blocked: boolean }

export default function Filters({ instanceId, canAct, refreshKey }: { instanceId: string; canAct: boolean; refreshKey: number }) {
  const { t, i18n } = useTranslation('mod:adguard-home');
  const [lists, setLists] = useState<FilterList[] | null>(null);
  const [rules, setRules] = useState<string | null>(null);
  const [services, setServices] = useState<Service[] | null>(null);
  const [form, setForm] = useState({ name: '', url: '', whitelist: false });
  const [rm, setRm] = useState<FilterList | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const { run, busy, error } = useAction();

  const load = useCallback(async () => {
    const [f, r, s] = await Promise.allSettled([
      apiFetch<{ lists: FilterList[] }>(`${base(instanceId)}/filters`),
      apiFetch<{ rules: string[] }>(`${base(instanceId)}/user-rules`),
      apiFetch<{ services: Service[] }>(`${base(instanceId)}/blocked-services`),
    ]);
    setLists(f.status === 'fulfilled' ? f.value.lists : []);
    setRules(r.status === 'fulfilled' ? r.value.rules.join('\n') : '');
    setServices(s.status === 'fulfilled' ? s.value.services : []);
  }, [instanceId]);
  useEffect(() => { setLists(null); void load(); }, [load, refreshKey]);

  const toggle = async (l: FilterList) => { if (await run(() => put(`${base(instanceId)}/filters`, { url: l.url, enabled: !l.enabled, whitelist: l.kind === 'allow' }))) await load(); };
  const addList = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => post(`${base(instanceId)}/filters`, { name: form.name.trim(), url: form.url.trim(), whitelist: form.whitelist }))) { setForm({ name: '', url: '', whitelist: false }); await load(); }
  };
  const remove = async () => {
    if (!rm) return;
    await run(() => post(`${base(instanceId)}/filters/remove`, { url: rm.url, whitelist: rm.kind === 'allow' }));
    setRm(null); await load();
  };
  const saveRules = async () => {
    const lines = (rules ?? '').split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l.trim() !== '');
    if (await run(() => put(`${base(instanceId)}/user-rules`, { rules: lines }))) setSaved(t('filters.rulesSaved'));
  };
  const flip = (id: string) => setServices((cur) => cur && cur.map((s) => (s.id === id ? { ...s, blocked: !s.blocked } : s)));
  const saveServices = async () => { if (await run(() => put(`${base(instanceId)}/blocked-services`, { ids: (services ?? []).filter((s) => s.blocked).map((s) => s.id) }))) setSaved(t('filters.servicesSaved')); };
  const date = (v: string | null) => (v ? new Date(v).toLocaleDateString(i18n.language) : t('filters.never'));

  return (
    <div className="flex flex-col gap-4" data-testid="adguard-filters">
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      {saved && <p role="status" className="text-sm text-hud-ok">{saved}</p>}
      <HudPanel title={t('filters.lists')}>
        {lists === null ? <p className="text-sm text-hud-muted">{t('loading')}</p> : lists.length === 0 ? <p className="text-sm text-hud-muted">{t('none')}</p> : (
          <table className="w-full text-left text-sm">
            <thead className="hud-label"><tr><th className="p-1">{t('filters.name')}</th><th className="p-1">{t('filters.kind')}</th><th className="p-1 text-right">{t('filters.rules')}</th><th className="p-1">{t('filters.updated')}</th>{canAct && <th className="p-1" />}</tr></thead>
            <tbody>
              {lists.map((l) => (
                <tr key={`${l.kind}|${l.url}`} className="border-t border-hud-border/50" data-testid="adguard-list-row">
                  <td className="max-w-xs truncate p-1" title={l.url}>{l.name}</td>
                  <td className="p-1 text-hud-muted">{t(`filters.kinds.${l.kind}`)}</td>
                  <td className="p-1 text-right tabular-nums">{l.rulesCount.toLocaleString(i18n.language)}</td>
                  <td className={`p-1 ${l.stale ? 'text-hud-warn' : 'text-hud-muted'}`}>{date(l.lastUpdated)}{l.stale ? ` · ${t('filters.stale')}` : ''}</td>
                  {canAct && (
                    <td className="whitespace-nowrap p-1 text-right">
                      <label className="mr-2 inline-flex items-center gap-1"><input type="checkbox" role="switch" checked={l.enabled} disabled={busy} onChange={() => void toggle(l)} aria-label={t('filters.enable', { name: l.name })} />{t(l.enabled ? 'filters.enabled' : 'filters.disabled')}</label>
                      <Button onClick={() => setRm(l)}>{t('filters.remove')}</Button>
                    </td>)}
                </tr>))}
            </tbody>
          </table>)}
        {canAct && (
          <form className="mt-3 flex flex-wrap items-end gap-3 border-t border-hud-border pt-3" onSubmit={(e) => void addList(e)}>
            <label className="flex min-w-40 flex-1 flex-col gap-1 text-sm"><span className="hud-label">{t('filters.name')}</span><input className={inputClass} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></label>
            <label className="flex min-w-60 flex-[2] flex-col gap-1 text-sm"><span className="hud-label">URL</span><input className={inputClass} type="url" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://" required /></label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.whitelist} onChange={(e) => setForm({ ...form, whitelist: e.target.checked })} />{t('filters.allowlist')}</label>
            <Button type="submit" variant="primary" disabled={busy || !form.name.trim() || !form.url.trim()}>{t('filters.add')}</Button>
          </form>)}
      </HudPanel>
      <HudPanel title={t('filters.userRules')} actions={canAct ? <Button variant="primary" disabled={busy || rules === null} onClick={() => void saveRules()}>{t('save')}</Button> : undefined}>
        <textarea className={`${inputClass} h-40 font-mono`} value={rules ?? ''} readOnly={!canAct} onChange={(e) => setRules(e.target.value)} aria-label={t('filters.userRules')} spellCheck={false} placeholder="||example.org^" />
        <p className="mt-1 text-xs text-hud-muted">{t('filters.rulesHelp')}</p>
      </HudPanel>
      <HudPanel title={t('filters.services')} actions={canAct ? <Button variant="primary" disabled={busy || !services?.length} onClick={() => void saveServices()}>{t('save')}</Button> : undefined}>
        {services === null ? <p className="text-sm text-hud-muted">{t('loading')}</p> : services.length === 0 ? <p className="text-sm text-hud-muted">{t('none')}</p> : (
          <ul className="grid gap-1 sm:grid-cols-2 lg:grid-cols-4" data-testid="adguard-services">
            {services.map((s) => <li key={s.id}><label className="flex items-center gap-2 text-sm"><input type="checkbox" role="switch" checked={s.blocked} disabled={!canAct} onChange={() => flip(s.id)} />{s.name}</label></li>)}
          </ul>)}
      </HudPanel>
      {rm && <ConfirmDialog title={t('filters.confirmRemove')} warning={t('filters.confirmRemoveText', { name: rm.name })} confirmLabel={t('filters.remove')} busy={busy} onConfirm={() => void remove()} onCancel={() => setRm(null)} />}
    </div>
  );
}
