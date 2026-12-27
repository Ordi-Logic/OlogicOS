import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button } from '@ologicos/sdk';
import ConfirmDialog from '../components/ConfirmDialog';
import { base, errText, post, useAction, type Svc } from '../useHost';

type Filter = 'all' | 'failed' | 'active';
type Act = 'start' | 'stop' | 'restart' | 'reload';
const ACTS: Act[] = ['start', 'stop', 'restart', 'reload'];

export default function Services({ instanceId, canAct }: { instanceId: string; canAct: boolean }) {
  const { t } = useTranslation('mod:linux-host-monitor');
  const [list, setList] = useState<Svc[] | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [pending, setPending] = useState<{ unit: string; action: Act } | null>(null);
  const [logs, setLogs] = useState<{ unit: string; text: string } | null>(null);
  const act = useAction();
  const logAct = useAction();

  const load = () => apiFetch<{ services: Svc[] }>(`${base(instanceId)}/services`).then((r) => { setList(r.services); setLoadErr(null); }).catch((e: Error) => setLoadErr(e.message));
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [instanceId]);
  const shown = (list ?? []).filter((s) => (filter === 'failed' ? s.active === 'failed' : filter === 'active' ? s.active === 'active' : true));
  const showLogs = (unit: string) => void logAct.run(() => apiFetch<{ text: string }>(`${base(instanceId)}/services/${encodeURIComponent(unit)}/logs?lines=50`)).then((r) => { if (r) setLogs({ unit, text: r.text }); });
  const doAct = () => pending && void act.run(() => post(`${base(instanceId)}/services/${encodeURIComponent(pending.unit)}/action`, { action: pending.action }), { success: true }).then((r) => { if (r) { setPending(null); void load(); } });
  const th = 'px-2 py-1 text-left text-xs font-normal text-hud-muted';

  return (
    <div className="flex h-full flex-col gap-3" data-testid="lhm-services">
      <div role="group" aria-label={t('services.filter')} className="flex gap-1">
        {(['all', 'failed', 'active'] as Filter[]).map((k) => <Button key={k} variant={filter === k ? 'primary' : undefined} aria-pressed={filter === k} data-testid={`lhm-filter-${k}`} onClick={() => setFilter(k)}>{t(`services.f.${k}`)}</Button>)}
        <Button className="ml-auto" onClick={() => void load()}>{t('refresh')}</Button>
      </div>
      {loadErr && <p role="alert" className="text-sm text-hud-danger">{errText(t, loadErr)}</p>}
      {list === null && !loadErr ? <p className="text-sm text-hud-muted">{t('loading')}</p> : (
        <div className="min-h-32 flex-1 overflow-auto"><table className="w-full text-sm"><thead><tr><th className={th}>{t('services.unit')}</th><th className={th}>{t('services.state')}</th><th className={th} /></tr></thead>
          <tbody>{shown.map((s) => (
            <tr key={s.unit} className="border-t border-hud-border/40" data-testid="lhm-svc-row">
              <td className="px-2 py-1">{s.unit}<div className="text-xs text-hud-muted">{s.description}</div></td>
              <td className={`px-2 py-1 text-xs ${s.active === 'failed' ? 'text-hud-danger' : s.active === 'active' ? 'text-hud-ok' : 'text-hud-muted'}`}>{s.active}/{s.sub}</td>
              <td className="px-2 py-1 text-right"><span className="inline-flex gap-1">
                <Button onClick={() => showLogs(s.unit)} disabled={!canAct || logAct.busy}>{t('services.logs')}</Button>
                {ACTS.map((a) => <Button key={a} data-testid={`lhm-svc-${a}`} disabled={!canAct} onClick={() => setPending({ unit: s.unit, action: a })}>{t(`services.a.${a}`)}</Button>)}
              </span></td></tr>))}
            {shown.length === 0 && <tr><td colSpan={3} className="px-2 py-3 text-sm text-hud-muted">{t('services.empty')}</td></tr>}</tbody></table></div>)}
      {logAct.error && <p role="alert" className="text-sm text-hud-danger">{errText(t, logAct.error)}</p>}
      {logs && <section className="shrink-0"><div className="mb-1 flex items-center justify-between gap-2"><h3 className="min-w-0 text-sm text-hud-primary">{t('services.journal', { unit: logs.unit })}</h3><Button data-testid="lhm-journal-close" onClick={() => setLogs(null)}>{t('services.closeLogs')}</Button></div><pre data-testid="lhm-journal" className="max-h-64 overflow-auto whitespace-pre-wrap rounded border border-hud-border bg-hud-bg p-2 font-mono text-xs">{logs.text || t('services.noLogs')}</pre></section>}
      {pending && <ConfirmDialog title={t('services.confirmTitle', { action: t(`services.a.${pending.action}`), unit: pending.unit })} warning={t('services.confirmWarn')} confirmLabel={t(`services.a.${pending.action}`)} busy={act.busy} error={errText(t, act.error)} onCancel={() => setPending(null)} onConfirm={doAct} />}
    </div>
  );
}
