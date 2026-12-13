import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, HudPanel } from '@ologicos/sdk';
import ConfirmDialog from '../components/ConfirmDialog';
import { base, errText, post, useAction, useLive, type Snapshot } from '../useOpnsense';

interface Firmware { status: string | null; version: string | null; updates: number; needsReboot: boolean; message: string | null }
interface Log { ts: string | null; severity: string | null; process: string | null; line: string }
const REBOOT_WORD = 'REBOOT'; // mot de confirmation imposé aussi par le serveur (non traduit volontairement)

export default function Services({ instanceId, snapshot: s, canAct, onChanged }: { instanceId: string; snapshot: Snapshot; canAct: boolean; onChanged: () => void }) {
  const { t, i18n } = useTranslation('mod:opnsense');
  const firmware = useLive<Firmware>(instanceId, '/firmware');
  const logs = useLive<Log[]>(instanceId, '/logs');
  const act = useAction();
  const [confirm, setConfirm] = useState(false);
  const b = base(instanceId);
  const svc = (name: string, action: string) => void act.run(async () => { await post(`${b}/services/${encodeURIComponent(name)}/${action}`); onChanged(); });

  return (
    <div className="flex flex-col gap-4">
      {act.error && <p role="alert" className="text-sm text-hud-danger">{t('actionError', { code: errText(t, act.error) })}</p>}
      {act.done && <p role="status" className="text-sm text-hud-ok">{t(act.done)}</p>}
      <HudPanel title={t('service.title')}>
        {s.services.length === 0 ? <p className="text-sm text-hud-muted">{t('none')}</p> : (
          <div className="overflow-auto"><table className="w-full text-left text-sm">
            <thead><tr className="hud-label"><th className="py-1 font-normal">{t('service.name')}</th><th className="font-normal">{t('service.description')}</th><th className="font-normal">{t('service.state')}</th><th /></tr></thead>
            <tbody>{s.services.map((x) => (
              <tr key={x.id} className="border-t border-hud-border/50">
                <td className="py-1">{x.name}</td><td className="text-hud-muted">{x.description}</td>
                <td className={x.running ? 'text-hud-ok' : 'text-hud-muted'}>{x.running ? t('service.running') : t('service.stopped')}</td>
                <td className="whitespace-nowrap text-right">{canAct && !x.locked && (
                  <span className="flex justify-end gap-1">
                    <Button className="!px-2 !py-0.5 text-xs" disabled={act.busy || x.running} onClick={() => svc(x.id, 'start')}>{t('service.start')}</Button>
                    <Button className="!px-2 !py-0.5 text-xs" disabled={act.busy || !x.running} onClick={() => svc(x.id, 'stop')}>{t('service.stop')}</Button>
                    <Button className="!px-2 !py-0.5 text-xs" disabled={act.busy} onClick={() => svc(x.id, 'restart')}>{t('service.restart')}</Button>
                  </span>)}</td>
              </tr>))}</tbody></table></div>)}
      </HudPanel>

      <HudPanel title={t('firmware.title')} actions={canAct && (
        <span className="flex gap-2">
          <Button disabled={act.busy} onClick={() => void act.run(async () => { await post(`${b}/firmware/check`); firmware.reload(); }, 'firmware.checkStarted')}>{t('firmware.check')}</Button>
          <Button variant="danger" onClick={() => setConfirm(true)}>{t('reboot.button')}</Button>
        </span>)}>
        {firmware.error ? <p role="alert" className="text-sm text-hud-danger">{errText(t, firmware.error)}</p> : firmware.data && (
          <p className="text-sm">{t('firmware.version')} {firmware.data.version ?? '—'} · {firmware.data.updates > 0 ? <span className="text-hud-warn">{t('firmware.updates')} : {firmware.data.updates}</span> : <span className="text-hud-ok">{t('firmware.upToDate')}</span>}
            {firmware.data.needsReboot && <span className="ml-2 text-hud-warn">{t('firmware.needsReboot')}</span>}</p>)}
      </HudPanel>

      <HudPanel title={t('logs.title')}>
        {logs.error ? <p role="alert" className="text-sm text-hud-danger">{errText(t, logs.error)}</p> : !logs.data || logs.data.length === 0 ? <p className="text-sm text-hud-muted">{logs.loading ? t('loading') : t('none')}</p> : (
          <div className="max-h-72 overflow-auto"><table className="w-full text-left text-xs">
            <thead><tr className="hud-label"><th className="py-1 font-normal">{t('logs.time')}</th><th className="font-normal">{t('logs.process')}</th><th className="font-normal">{t('logs.message')}</th></tr></thead>
            <tbody>{logs.data.map((l, i) => <tr key={i} className="border-t border-hud-border/50"><td className="whitespace-nowrap py-1 text-hud-muted">{l.ts ? new Date(l.ts).toLocaleString(i18n.language) : '—'}</td><td>{l.process ?? '—'}</td><td className="break-all">{l.line}</td></tr>)}</tbody></table></div>)}
      </HudPanel>

      {confirm && <ConfirmDialog title={t('reboot.title')} warning={t('reboot.warn')} word={REBOOT_WORD} confirmLabel={t('reboot.confirm')} busy={act.busy}
        onCancel={() => setConfirm(false)} onConfirm={() => void act.run(async () => { await post(`${b}/reboot`, { confirm: REBOOT_WORD }); setConfirm(false); }, 'reboot.started')} />}
    </div>
  );
}
