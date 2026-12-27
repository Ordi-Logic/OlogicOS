import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button } from '@ologicos/sdk';
import ConfirmDialog from '../components/ConfirmDialog';
import { base, errText, post, useAction, type Proc } from '../useHost';

type Sort = 'cpu' | 'mem';
export default function Processes({ instanceId, canAct }: { instanceId: string; canAct: boolean }) {
  const { t } = useTranslation('mod:linux-host-monitor');
  const [sort, setSort] = useState<Sort>('cpu');
  const [list, setList] = useState<Proc[] | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [pending, setPending] = useState<{ p: Proc; signal: 'TERM' | 'KILL' } | null>(null);
  const act = useAction();
  const load = () => apiFetch<{ processes: Proc[] }>(`${base(instanceId)}/processes?sort=${sort}&limit=20`).then((r) => { setList(r.processes); setLoadErr(null); }).catch((e: Error) => setLoadErr(e.message));
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [instanceId, sort]);
  const send = () => pending && void act.run(() => post(`${base(instanceId)}/processes/${pending.p.pid}/signal`, { signal: pending.signal }), { success: true }).then((r) => { if (r) { setPending(null); void load(); } });
  const th = 'px-2 py-1 text-left text-xs font-normal text-hud-muted';
  return (
    <div className="flex flex-col gap-3" data-testid="lhm-processes">
      <div role="group" aria-label={t('processes.sort')} className="flex gap-1">
        {(['cpu', 'mem'] as Sort[]).map((k) => <Button key={k} variant={sort === k ? 'primary' : undefined} aria-pressed={sort === k} data-testid={`lhm-sort-${k}`} onClick={() => setSort(k)}>{t(`processes.by.${k}`)}</Button>)}
        <Button className="ml-auto" onClick={() => void load()}>{t('refresh')}</Button>
      </div>
      {loadErr && <p role="alert" className="text-sm text-hud-danger">{errText(t, loadErr)}</p>}
      {list === null && !loadErr ? <p className="text-sm text-hud-muted">{t('loading')}</p> : (
        <table className="w-full text-sm"><thead><tr><th className={th}>PID</th><th className={th}>{t('processes.user')}</th><th className={th}>{t('processes.command')}</th><th className={th}>CPU %</th><th className={th}>RAM %</th><th className={th}>{t('processes.elapsed')}</th><th className={th} /></tr></thead>
          <tbody>{(list ?? []).map((p) => (
            <tr key={p.pid} className="border-t border-hud-border/40" data-testid="lhm-proc-row">
              <td className="px-2 py-1 tabular-nums">{p.pid}</td><td className="px-2 py-1">{p.user}</td><td className="px-2 py-1">{p.command}</td>
              <td className="px-2 py-1 tabular-nums">{p.cpu.toFixed(1)}</td><td className="px-2 py-1 tabular-nums">{p.mem.toFixed(1)}</td><td className="px-2 py-1 text-xs text-hud-muted">{p.elapsed}</td>
              <td className="px-2 py-1 text-right"><span className="inline-flex gap-1">
                <Button disabled={!canAct || p.pid < 2} data-testid="lhm-term" onClick={() => setPending({ p, signal: 'TERM' })}>SIGTERM</Button>
                <Button disabled={!canAct || p.pid < 2} data-testid="lhm-kill" onClick={() => setPending({ p, signal: 'KILL' })}>SIGKILL</Button></span></td></tr>))}</tbody></table>)}
      {pending && <ConfirmDialog title={t('processes.confirmTitle', { signal: `SIG${pending.signal}`, pid: pending.p.pid, command: pending.p.command })} warning={pending.signal === 'KILL' ? t('processes.warnKill') : t('processes.warnTerm')} confirmLabel={`SIG${pending.signal}`} busy={act.busy} error={errText(t, act.error)} onCancel={() => setPending(null)} onConfirm={send} />}
    </div>
  );
}
