import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { apiDownload, apiFetch } from '../../auth/session';
import { Button, inputClass } from '../../components/ui';
import { Field, Notice, errText } from '../system/shared';
import { ExtensionDeviceList, type ExtensionDevice } from './ExtensionDevices';

const KEY = ['extension'];
const secureOrigin = () => window.location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(window.location.hostname);

/** Appairage de l'extension navigateur du Coffre-fort : code à usage unique et liste des navigateurs. */
export default function ExtensionSection() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [code, setCode] = useState<string | null>(null);
  // Rafraîchi tant qu'un code attend : le navigateur appairé apparaît de lui-même.
  const { data, error } = useQuery({ queryKey: KEY, queryFn: () => apiFetch<{ enabled: boolean; devices: ExtensionDevice[] }>('/api/auth/extension'), refetchInterval: code ? 5000 : false });
  const pairing = useMutation({
    mutationFn: () => apiFetch<{ code: string }>('/api/auth/extension/pairing-code', { method: 'POST' }),
    onSuccess: (r) => setCode(r.code),
  });
  const download = useMutation({
    mutationFn: (target: 'chrome' | 'firefox') => apiDownload(`/api/auth/extension/download/${target}`),
    onSuccess: ({ blob, filename }) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = filename; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
  });
  const failure = error ?? pairing.error ?? download.error;
  return (
    <div className="flex max-w-2xl flex-col gap-3" data-testid="extension-section">
      <p className="text-sm text-hud-muted">{t('extension.intro')}</p>
      {data && !data.enabled && <Notice kind="error">{t('extension.disabled')}</Notice>}
      {!secureOrigin() && <p className="text-xs text-hud-warn">{t('extension.needsHttps')}</p>}
      {data?.enabled && (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            <Button disabled={download.isPending} onClick={() => download.mutate('chrome')}>{t('extension.downloadChrome')}</Button>
            <Button disabled={download.isPending} onClick={() => download.mutate('firefox')}>{t('extension.downloadFirefox')}</Button>
          </div>
          <p className="text-xs text-hud-muted">{t('extension.installChrome')}</p>
          <p className="text-xs text-hud-muted">{t('extension.installFirefox')}</p>
          <p className="text-xs text-hud-muted">{t('extension.updateHint')}</p>
        </div>
      )}
      {data?.enabled && <div><Button variant="primary" disabled={pairing.isPending} onClick={() => pairing.mutate()}>{t('extension.connect')}</Button></div>}
      {code && (
        <div className="flex flex-col gap-2 rounded-md border border-hud-ok/60 p-2">
          <p className="text-sm text-hud-ok">{t('extension.once')}</p>
          <Field label={t('extension.server')}><input readOnly className={`${inputClass} font-mono`} value={window.location.origin} onFocus={(e) => e.target.select()} /></Field>
          <Field label={t('extension.code')}><input readOnly className={`${inputClass} font-mono text-lg`} value={code} onFocus={(e) => e.target.select()} data-testid="extension-code" /></Field>
        </div>
      )}
      {data && <ExtensionDeviceList devices={data.devices} base="/api/auth/extension/devices" onRevoked={() => { setCode(null); void qc.invalidateQueries({ queryKey: KEY }); }} />}
      {failure && <Notice kind="error">{errText(t, failure)}</Notice>}
    </div>
  );
}
