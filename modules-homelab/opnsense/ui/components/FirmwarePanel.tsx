import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, HudPanel } from '@ologicos/sdk';
import ConfirmDialog from './ConfirmDialog';
import { base, errText, post, useAction, useLive } from '../useOpnsense';

interface Pkg { name: string; current: string | null; next: string | null; reason: string | null }
interface Firmware {
  state: 'unknown' | 'up_to_date' | 'updates' | 'major_only' | 'error';
  version: string | null; updates: number; packages: Pkg[]; needsReboot: boolean;
  lastCheck: string | null; majorVersion: string | null; message: string | null;
}
interface Progress { busy: boolean; status: 'running' | 'done' | 'reboot' | 'error'; log?: string }
type Phase = 'running' | 'rebooting' | 'done' | 'failed';

const UPDATE_WORD = 'UPDATE'; // mot de confirmation imposé aussi par le serveur (non traduit volontairement)
export const POLL_MS = 5000;
const IDLE_ERRORS_MAX = 3; // juste après le lancement, OPNsense peut n'avoir encore ni verrou ni journal

/**
 * Suit l'opération firmware en cours tant que `active`. Une API injoignable n'est pas un échec :
 * OPNsense relance son interface web pendant une mise à jour et peut redémarrer.
 */
function useProgress(instanceId: string, active: boolean, onFinished: () => void) {
  const [phase, setPhase] = useState<Phase | null>(null);
  const [log, setLog] = useState('');
  const finished = useRef(onFinished); // en ref : un nouveau callback ne doit pas relancer le suivi (il oublierait la coupure)
  finished.current = onFinished;
  useEffect(() => {
    if (!active) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    let outage = false;
    let idleErrors = 0;
    setPhase('running'); setLog('');
    const finish = (p: Phase) => { setPhase(p); finished.current(); };
    const tick = async () => {
      try {
        const p = await apiFetch<Progress>(`${base(instanceId)}/firmware/progress`);
        if (!alive) return;
        if (p.log) setLog(p.log);
        if (p.busy) { idleErrors = 0; setPhase(p.status === 'reboot' ? 'rebooting' : 'running'); }
        else if (outage || p.status === 'done') return finish('done');
        else if (p.status === 'reboot') setPhase('rebooting');
        else if (p.status === 'error' && ++idleErrors >= IDLE_ERRORS_MAX) return finish('failed');
      } catch {
        if (!alive) return;
        outage = true; setPhase('rebooting');
      }
      timer = setTimeout(() => void tick(), POLL_MS);
    };
    timer = setTimeout(() => void tick(), POLL_MS);
    return () => { alive = false; clearTimeout(timer); };
  }, [instanceId, active]);
  return { phase, log };
}

export default function FirmwarePanel({ instanceId, canAct, extraActions, collapsible = false }: { instanceId: string; canAct: boolean; extraActions?: ReactNode; collapsible?: boolean }) {
  const { t } = useTranslation('mod:opnsense');
  const { data, error, reload } = useLive<Firmware>(instanceId, '/firmware');
  const act = useAction();
  const [confirm, setConfirm] = useState(false);
  const [tracking, setTracking] = useState(false);
  const b = base(instanceId);

  const { phase, log } = useProgress(instanceId, tracking, () => { setTracking(false); reload(); });

  // Une opération déjà en cours (autre onglet, Co-Pilote, interface OPNsense) est reprise à l'ouverture.
  useEffect(() => {
    if (!canAct) return;
    let alive = true;
    apiFetch<Progress>(`${b}/firmware/progress`).then((p) => { if (alive && p?.busy) setTracking(true); }, () => undefined);
    return () => { alive = false; };
  }, [b, canAct]);

  const check = () => void act.run(async () => { await post(`${b}/firmware/check`); setTracking(true); });
  const install = () => void act.run(async () => {
    try { await post(`${b}/firmware/update`, { confirm: UPDATE_WORD }); setTracking(true); } finally { setConfirm(false); }
  });
  const locked = act.busy || tracking;

  return (
    <HudPanel title={t('firmware.title')} collapsible={collapsible} defaultOpen={!collapsible} actions={canAct && (
      <span className="flex gap-2">
        <Button disabled={locked} onClick={check}>{t('firmware.check')}</Button>
        {data?.state === 'updates' && <Button variant="primary" disabled={locked} onClick={() => setConfirm(true)}>{t('firmware.install')}</Button>}
        {extraActions}
      </span>)}>
      <div className="flex flex-col gap-2 text-sm">
        {act.error && <p role="alert" className="text-hud-danger">{t('actionError', { code: errText(t, act.error) })}</p>}
        {error ? <p role="alert" className="text-hud-danger">{errText(t, error)}</p> : data && (
          <p>
            {t('firmware.version')} {data.version ?? '—'} · {data.state === 'updates' ? <span className="text-hud-warn">{t('firmware.updates')} : {data.updates}</span>
              : <span className={data.state === 'up_to_date' ? 'text-hud-ok' : data.state === 'error' ? 'text-hud-danger' : 'text-hud-muted'}>{t(`firmware.state.${data.state}`)}</span>}
            {data.state === 'updates' && data.needsReboot && <span className="ml-2 text-hud-warn">{t('firmware.needsReboot')}</span>}
            {data.lastCheck && <span className="ml-2 text-xs text-hud-muted">{t('firmware.lastCheck', { date: data.lastCheck })}</span>}
          </p>)}
        {data?.state === 'error' && data.message && <p className="text-xs text-hud-muted">{data.message}</p>}
        {data?.majorVersion && <p className="text-xs text-hud-muted">{t('firmware.majorAvailable', { version: data.majorVersion })}</p>}
        {phase && <p role="status" data-testid="opnsense-firmware-phase" className={phase === 'failed' ? 'text-hud-danger' : phase === 'done' ? 'text-hud-ok' : 'text-hud-warn'}>{t(`firmware.phase.${phase}`)}</p>}
        {data && data.packages.length > 0 && !tracking && (
          <div className="max-h-64 overflow-auto"><table className="w-full text-left text-xs">
            <thead><tr className="hud-label"><th className="py-1 font-normal">{t('firmware.pkg.name')}</th><th className="font-normal">{t('firmware.pkg.current')}</th><th className="font-normal">{t('firmware.pkg.next')}</th><th className="font-normal">{t('firmware.pkg.reason')}</th></tr></thead>
            <tbody>{data.packages.map((p) => (
              <tr key={p.name} className="border-t border-hud-border/50">
                <td className="py-1">{p.name}</td><td className="text-hud-muted">{p.current ?? '—'}</td><td>{p.next ?? '—'}</td>
                <td className="text-hud-muted">{p.reason ? t(`firmware.reason.${p.reason}`, { defaultValue: p.reason }) : '—'}</td>
              </tr>))}</tbody>
          </table></div>)}
        {log && (
          <details open={tracking}>
            <summary className="hud-label cursor-pointer">{t('firmware.log')}</summary>
            <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all text-xs text-hud-muted">{log}</pre>
          </details>)}
      </div>
      {confirm && <ConfirmDialog title={t('firmware.confirmTitle')} warning={`${t('firmware.confirmWarn')}${data?.needsReboot ? ` ${t('firmware.confirmReboot')}` : ''}`}
        word={UPDATE_WORD} confirmLabel={t('firmware.install')} busy={act.busy} onCancel={() => setConfirm(false)} onConfirm={install} />}
    </HudPanel>
  );
}
