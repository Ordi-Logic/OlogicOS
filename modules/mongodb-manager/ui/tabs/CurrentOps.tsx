import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, HudPanel } from '@ologicos/sdk';
import { base, errText, post, useAction, type LiveOp } from '../useMongo';

const POLL_MS = 5000;

export default function CurrentOps({ instanceId, canWrite, slowSec }: { instanceId: string; canWrite: boolean; slowSec: number }) {
  const { t } = useTranslation('mod:mongodb-manager');
  const [ops, setOps] = useState<LiveOp[]>([]);
  const [loadErr, setLoadErr] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const { run, busy, error } = useAction();

  const load = useCallback(async () => {
    try { setOps((await apiFetch<{ ops: LiveOp[] }>(`${base(instanceId)}/ops`)).ops); setLoadErr(false); } catch { setLoadErr(true); }
  }, [instanceId]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  const kill = (op: LiveOp) => {
    if (!canWrite) return;
    const id = String(op.opid);
    if (confirm !== id) { setConfirm(id); return; }
    setConfirm(null);
    void run(() => post(`${base(instanceId)}/ops/kill`, { opid: op.opid, confirm: op.opid })).then((r) => { if (r) void load(); });
  };

  return (
    <div className="flex flex-col gap-3" data-testid="mongo-ops">
      {!canWrite && <p className="text-xs text-hud-warn">{t('currentOps.readOnlyHint')}</p>}
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      <HudPanel>
        <table className="w-full text-sm">
          <thead><tr className="text-left text-hud-muted"><th className="px-3 py-1.5">{t('currentOps.opid')}</th><th>{t('currentOps.ns')}</th><th>{t('currentOps.op')}</th><th>{t('currentOps.secs')}</th><th>{t('currentOps.plan')}</th><th>{t('currentOps.client')}</th><th /></tr></thead>
          <tbody>
            {ops.map((o) => {
              const slow = o.secs >= slowSec || o.waiting;
              return (
                <tr key={String(o.opid)} className={`border-t border-hud-border/50 ${slow ? 'text-hud-warn' : ''}`} data-testid="mongo-op-row">
                  <td className="px-3 py-1.5 tabular-nums">{String(o.opid)}</td><td>{o.ns || '—'}</td><td>{o.op}{o.waiting ? ` · ${t('currentOps.waiting')}` : ''}</td>
                  <td className="tabular-nums">{o.secs} {t('unit.sec')}</td><td>{o.planSummary ?? '—'}</td><td className="text-xs">{o.client ?? '—'}</td>
                  <td className="pr-3 text-right"><Button type="button" disabled={!canWrite || busy} onClick={() => kill(o)} data-testid="mongo-kill">{confirm === String(o.opid) ? t('currentOps.confirmKill') : t('currentOps.kill')}</Button></td>
                </tr>);
            })}
            {ops.length === 0 && <tr><td colSpan={7} className="px-3 py-2 text-hud-muted">{loadErr ? t('loadError') : t('currentOps.none')}</td></tr>}
          </tbody>
        </table>
      </HudPanel>
    </div>
  );
}
