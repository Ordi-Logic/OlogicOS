import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, useAuthRole, type WidgetProps } from '@ologicos/sdk';
import { useLoad, post, statusTone, B, type Summary } from './api';

/** Vue compacte : le moteur est à instance unique, le cœur fournit toujours son instanceId. */
export default function Widget({ compact = false }: WidgetProps) {
  const { t, i18n } = useTranslation('mod:automation-engine');
  const { data, error, reload } = useLoad<Summary>(`${B}/summary`);
  const canAct = useAuthRole(['admin', 'operator']);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const run = async (id: string) => {
    setBusy(id); setFailed(false);
    try { await post(`/rules/${id}/run`); setConfirm(null); await reload(); } catch { setFailed(true); } finally { setBusy(null); }
  };

  if (error && !data) return <div className="border border-hud-accent bg-hud-surface p-3 text-sm text-hud-danger">{t('loadError')}</div>;
  const ok = data?.runs24h.success ?? 0; const bad = (data?.runs24h.failed ?? 0) + (data?.runs24h.partial ?? 0);
  return (
    <div className={`flex flex-col gap-2 border border-hud-accent bg-hud-surface text-hud-primary ${compact ? 'p-2 text-xs' : 'p-3 text-sm'}`}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-medium">{t('widget.title')}</span>
        <span className="tabular-nums">{t('widget.activeRules', { count: data?.activeRules ?? 0, total: data?.totalRules ?? 0 })}</span>
      </div>
      <div className="flex gap-4 text-hud-text">
        <span><span className="text-hud-ok tabular-nums">{ok}</span> {t('widget.success')}</span>
        <span><span className={`tabular-nums ${bad ? 'text-hud-danger' : ''}`}>{bad}</span> {t('widget.errors')}</span>
        <span className="text-hud-muted">{t('widget.last24h')}</span>
      </div>
      <p className="truncate text-hud-muted">
        {data?.lastRun
          ? <>{t('widget.last')} : <span className="text-hud-text">{data.lastRun.ruleName}</span> <span className={statusTone(data.lastRun.status)}>{t(`status.${data.lastRun.status}`, { defaultValue: data.lastRun.status })}</span> · {new Date(data.lastRun.startedAt).toLocaleTimeString(i18n.language)}</>
          : t('widget.none')}
      </p>
      {canAct && !!data?.pinned.length && (
        <div className="flex flex-wrap gap-2">
          {data.pinned.map((m) => confirm === m.id ? (
            <span key={m.id} className="flex items-center gap-1">
              <Button variant="danger" disabled={busy === m.id} onClick={() => void run(m.id)}>{t('widget.confirmRun', { name: m.name })}</Button>
              <Button onClick={() => setConfirm(null)}>{t('common.cancel')}</Button>
            </span>
          ) : <Button key={m.id} variant="primary" disabled={busy !== null} onClick={() => (m.destructive ? setConfirm(m.id) : void run(m.id))}>{m.name}</Button>)}
        </div>
      )}
      {failed && <p role="alert" className="text-hud-danger">{t('errors.generic')}</p>}
    </div>
  );
}
