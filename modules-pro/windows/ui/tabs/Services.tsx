import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, inputClass } from '@ologicos/sdk';
import ConfirmDialog from '../components/ConfirmDialog';
import { API, base, errText, post, useAction, type Svc } from '../useWindows';

type Filter = 'all' | 'stopped' | 'monitored';
type Act = 'start' | 'restart' | 'stop';
const ACTS: Act[] = ['start', 'restart', 'stop'];

export default function Services({ instanceId, canAct, onChanged }: { instanceId: string; canAct: boolean; onChanged: () => void }) {
  const { t } = useTranslation('mod:windows');
  const [list, setList] = useState<Svc[] | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [pending, setPending] = useState<{ name: string; action: Act } | null>(null);
  const act = useAction();

  const load = useCallback(() => apiFetch<{ services: Svc[] }>(`${base(instanceId)}/services`)
    .then((r) => { setList(r.services); setLoadErr(null); }).catch((e: Error) => setLoadErr(e.message)), [instanceId]);
  useEffect(() => { void load(); }, [load]);
  const q = search.trim().toLowerCase();
  const shown = (list ?? []).filter((s) => (filter === 'stopped' ? s.state === 'Stopped' : filter === 'monitored' ? s.monitored : true)
    && (!q || s.name.toLowerCase().includes(q) || (s.displayName ?? '').toLowerCase().includes(q)));
  const cancel = useCallback(() => setPending(null), []);
  const doAct = () => pending && void act.run(() => post(`${API}/${instanceId}/services/${encodeURIComponent(pending.name)}/${pending.action}`))
    .then((r) => { if (r) { setPending(null); void load(); onChanged(); } });
  const th = 'px-2 py-1 text-left text-xs font-normal text-hud-muted';

  return (
    <div className="flex flex-col gap-3" data-testid="win-services">
      <div role="group" aria-label={t('services.filter')} className="flex flex-wrap gap-1">
        {(['all', 'stopped', 'monitored'] as Filter[]).map((k) => <Button key={k} variant={filter === k ? 'primary' : undefined} aria-pressed={filter === k} data-testid={`win-filter-${k}`} onClick={() => setFilter(k)}>{t(`services.f.${k}`)}</Button>)}
        <input className={`${inputClass} !w-48`} type="search" aria-label={t('services.search')} placeholder={t('services.search')} value={search} onChange={(e) => setSearch(e.target.value)} />
        <Button className="ml-auto" onClick={() => void load()}>{t('refresh')}</Button>
      </div>
      {loadErr && <p role="alert" className="text-sm text-hud-danger">{errText(t, loadErr)}</p>}
      {list === null && !loadErr ? <p className="text-sm text-hud-muted">{t('loading')}</p> : (
        <div className="overflow-auto"><table className="w-full text-sm">
          <thead><tr><th className={th}>{t('services.name')}</th><th className={th}>{t('services.state')}</th><th className={th}>{t('services.startMode')}</th><th className={th}>{t('services.account')}</th><th className={th} /></tr></thead>
          <tbody>{shown.map((s) => (
            <tr key={s.name} className="border-t border-hud-border/40" data-testid="win-svc-row">
              <td className="px-2 py-1">{s.name}<div className="text-xs text-hud-muted">{s.displayName}</div></td>
              <td className={`px-2 py-1 text-xs ${s.state === 'Running' ? 'text-hud-ok' : s.state === 'Stopped' && (s.monitored || s.startMode === 'Auto') ? 'text-hud-danger' : 'text-hud-muted'}`}>{s.state ? t(`services.s.${s.state}`, { defaultValue: s.state }) : '—'}</td>
              <td className="px-2 py-1 text-xs">{s.startMode ? t(`services.m.${s.startMode}`, { defaultValue: s.startMode }) : '—'}</td>
              <td className="px-2 py-1 text-xs text-hud-muted">{s.account ?? '—'}</td>
              <td className="px-2 py-1 text-right"><span className="inline-flex gap-1">
                {ACTS.map((a) => <Button key={a} data-testid={`win-svc-${a}`} disabled={!canAct || (a === 'start' ? s.state === 'Running' : s.state !== 'Running')} onClick={() => setPending({ name: s.name, action: a })}>{t(`services.a.${a}`)}</Button>)}
              </span></td></tr>))}
            {list !== null && shown.length === 0 && <tr><td colSpan={5} className="px-2 py-3 text-sm text-hud-muted">{t('services.empty')}</td></tr>}</tbody></table></div>)}
      {pending && <ConfirmDialog title={t('services.confirmTitle', { action: t(`services.a.${pending.action}`), name: pending.name })} warning={t('services.confirmWarn')} confirmLabel={t(`services.a.${pending.action}`)} busy={act.busy} error={errText(t, act.error)} onCancel={cancel} onConfirm={doAct} />}
    </div>
  );
}
