import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button } from '@ologicos/sdk';
import { MODULE } from '../useScanner';

interface OuiInfo { source: 'bundled' | 'updated'; updatedAt: string | null; entries: number }

/** Base des fabricants (OUI) : source, date, taille et mise à jour depuis le registre IEEE (opérateur/admin). */
export default function OuiStatus({ canAct }: { canAct: boolean }) {
  const { t, i18n } = useTranslation('mod:network-scanner');
  const [info, setInfo] = useState<OuiInfo | null>(null);
  const [state, setState] = useState<'idle' | 'running' | 'done' | 'fail'>('idle');
  const [code, setCode] = useState<string | null>(null);
  const load = useCallback(() => { void apiFetch<OuiInfo>(`/api/modules/${MODULE}/oui`).then(setInfo).catch(() => setInfo(null)); }, []);
  useEffect(load, [load]);

  const update = async () => {
    setState('running'); setCode(null);
    try { const r = await apiFetch<OuiInfo>(`/api/modules/${MODULE}/oui/update`, { method: 'POST' }); setInfo(r); setState('done'); }
    catch (e) { setCode(e instanceof ApiError ? e.message : 'error'); setState('fail'); }
  };
  const fmt = (n: number) => n.toLocaleString(i18n.language);
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-hud-border pt-2 text-xs text-hud-muted" data-testid="oui-status">
      <span className="hud-label">{t('oui.title')}</span>
      {info?.source && (
        <span data-testid="oui-info">
          {info.source === 'updated' && info.updatedAt
            ? t('oui.updated', { date: new Date(info.updatedAt).toLocaleDateString(i18n.language), n: fmt(info.entries) })
            : t('oui.bundled', { n: fmt(info.entries) })}
        </span>)}
      {canAct && <Button type="button" disabled={state === 'running'} onClick={() => void update()}>{state === 'running' ? t('oui.updating') : t('oui.update')}</Button>}
      {state === 'done' && <span role="status" className="text-hud-ok">{t('oui.done')}</span>}
      {state === 'fail' && <span role="alert" className="text-hud-danger">{t(`oui.errors.${code}`, { defaultValue: t('oui.errors.error') })}</span>}
    </div>
  );
}
