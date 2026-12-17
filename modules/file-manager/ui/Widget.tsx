import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, Icon, useOpenWorkspace, type WidgetProps } from '@ologicos/sdk';
import { MODULE_ID, base, type Storage, type Transfer } from './api';

export default function Widget({ instanceId, mode, compact = false }: WidgetProps) {
  const { t } = useTranslation('mod:file-manager');
  const openWorkspace = useOpenWorkspace();
  const [storages, setStorages] = useState<Storage[] | null>(null);
  const [running, setRunning] = useState(0);
  const load = useCallback(() => {
    apiFetch<{ storages: Storage[] }>(`${base}/storages`).then((r) => setStorages(r.storages)).catch(() => setStorages([]));
    apiFetch<{ transfers: Transfer[] }>(`${base}/transfers`).then((r) => setRunning(r.transfers.filter((x) => x.status === 'running' || x.status === 'queued').length)).catch(() => {});
  }, []);
  useEffect(() => {
    load();
    const id = setInterval(load, 30_000);
    return () => clearInterval(id);
  }, [load]);
  const one = mode === 'single' ? storages?.find((s) => s.ref === `${MODULE_ID}:${instanceId}`) : undefined;
  return (
    <div className={`flex flex-col gap-2 text-hud-text ${compact ? 'p-2 text-xs' : 'p-3 text-sm'}`}>
      <div className="flex items-center gap-2">
        <Icon name="folder" size={16} className="shrink-0 text-hud-accent" />
        <span className="min-w-0 flex-1 truncate">{one ? `${one.name} · ${t(`types.${one.type}`)}` : t('widget.storages', { count: storages?.length ?? 0 })}</span>
      </div>
      {running > 0 && <p className="text-xs text-hud-warn">{t('widget.running', { count: running })}</p>}
      <Button onClick={() => openWorkspace(MODULE_ID, one ? { instanceId } : {})}>{t('widget.open')}</Button>
    </div>
  );
}
