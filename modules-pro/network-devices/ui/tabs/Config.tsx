import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, HudPanel } from '@ologicos/sdk';
import ConfirmDialog from '../components/ConfirmDialog';
import { base, errText, post, useAction, type Model } from '../useNetworkDevices';

/** Visualiseur de running-config (secrets masqués côté serveur) et sauvegarde en mémoire non volatile. */
export default function Config({ instanceId, model, canAct, cliEnabled }: { instanceId: string; model: Model | null; canAct: boolean; cliEnabled: boolean }) {
  const { t } = useTranslation('mod:network-devices');
  const [text, setText] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [saved, setSaved] = useState(false);
  const load = useAction(); const save = useAction();
  const usable = canAct && cliEnabled && !!model && model.osFamily !== 'snmp-generic';
  const canSave = usable && model.capabilities.supportsSaveConfig;
  return (
    <div className="flex flex-col gap-4" data-testid="nd-config">
      {!usable && <p className="text-sm text-hud-muted" data-testid="nd-config-unavailable">{canAct ? t('config.unavailable') : t('panel.readOnly')}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button data-testid="nd-config-load" disabled={!usable || load.busy} onClick={() => void load.run(() => apiFetch<{ text: string; truncated: boolean }>(`${base(instanceId)}/running-config`)).then((r) => { if (r) { setText(r.text); setTruncated(r.truncated); } })}>{load.busy ? t('loading') : t('config.load')}</Button>
        {canSave && <Button variant="primary" data-testid="nd-write-memory" onClick={() => { setSaved(false); setConfirm(true); }}>{t('config.writeMemory')}</Button>}
        {saved && <span role="status" className="text-sm text-hud-ok" data-testid="nd-saved">{t('config.saved')}</span>}
        {load.error && <span role="alert" className="text-sm text-hud-danger">{errText(t, load.error)}</span>}
      </div>
      {text !== null && (
        <HudPanel title={t('config.running')}>
          <p className="mb-2 text-xs text-hud-muted">{t('config.masked')}{truncated ? ` ${t('config.truncated')}` : ''}</p>
          <pre className="max-h-[60vh] overflow-auto whitespace-pre text-xs text-hud-text" data-testid="nd-config-text" tabIndex={0}>{text}</pre>
        </HudPanel>)}
      {confirm && (
        <ConfirmDialog title={t('config.confirmTitle')} warning={t('config.confirmWarn')} confirmLabel={t('config.writeMemory')} busy={save.busy} error={errText(t, save.error)} onCancel={() => setConfirm(false)}
          onConfirm={() => void save.run(() => post(`${base(instanceId)}/save`)).then((r) => { if (r) { setConfirm(false); setSaved(true); } })} />)}
    </div>
  );
}
