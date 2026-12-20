import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, useAuthRole, useOpenWorkspace, type WidgetProps } from '@ologicos/sdk';
import { B, contextText, post, sevDot, sinceText, titleOf, useLoad, type Summary } from './api';

/** Vue compacte : le module est à instance unique (le cœur fournit toujours son instanceId). */
export default function Widget({ compact = false }: WidgetProps) {
  const { t, i18n } = useTranslation('mod:incident-center');
  const { data, error, reload } = useLoad<Summary>(`${B}/summary`);
  const canAct = useAuthRole(['admin', 'operator']);
  const openWorkspace = useOpenWorkspace();
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const ack = async (id: string) => {
    setBusy(id); setFailed(false);
    try { await post(`/incidents/${id}/ack`); await reload(); } catch { setFailed(true); } finally { setBusy(null); }
  };

  if (error && !data) return <div className="border border-hud-accent bg-hud-surface p-3 text-sm text-hud-danger">{t('loadError')}</div>;
  const counters: { key: 'critical' | 'warning' | 'suppressed'; tone: string }[] = [
    { key: 'critical', tone: 'text-hud-danger' }, { key: 'warning', tone: 'text-hud-warn' }, { key: 'suppressed', tone: 'text-hud-muted' },
  ];
  return (
    <div className={`flex flex-col gap-2 border border-hud-accent bg-hud-surface text-hud-primary ${compact ? 'p-2 text-xs' : 'p-3 text-sm'}`}>
      <div className="grid grid-cols-3 gap-2 text-center" role="group" aria-label={t('widget.title')}>
        {counters.map((c) => (
          <div key={c.key} className="rounded border border-hud-border p-1" data-testid={`count-${c.key}`}>
            <div className={`text-lg font-semibold tabular-nums ${data?.[c.key] ? c.tone : 'text-hud-muted'}`}>{data?.[c.key] ?? 0}</div>
            <div className="text-hud-muted">{t(`widget.${c.key}`)}</div>
          </div>
        ))}
      </div>
      {failed && <p role="alert" className="text-hud-danger">{t('errors.generic')}</p>}
      {data && data.top.length === 0 && <p className="text-hud-muted">{t('widget.none')}</p>}
      <ul className="flex flex-col gap-1">
        {(data?.top ?? []).slice(0, compact ? 2 : 4).map((i) => (
          <li key={i.id} className="flex items-center gap-2" data-testid="widget-incident">
            <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${sevDot(i.severity)}`} role="img" aria-label={t(`severity.${i.severity}`)} />
            <button type="button" className="min-w-0 flex-1 text-left hover:text-hud-accent" data-testid="widget-open" aria-label={`${t('widget.open')} — ${titleOf(i, i18n.language)}`}
              onClick={() => openWorkspace('incident-center', { prompt: i.id })}>
              <span className="block truncate" title={titleOf(i, i18n.language)}>{titleOf(i, i18n.language)}</span>
              <span className="block truncate text-xs text-hud-muted" data-testid="widget-context" title={contextText(i.contextLine, i.sourceModule, t)}>
                {[contextText(i.contextLine, i.sourceModule, t), sinceText(i.firstSeenAt, t)].filter(Boolean).join(' • ')}
              </span>
            </button>
            {i.occurrenceCount > 1 && <span className="tabular-nums text-hud-muted">×{i.occurrenceCount}</span>}
            {i.correlated && <span className="text-hud-muted">{t('widget.correlated')}</span>}
            {i.escalating && <span className="text-hud-warn" title={t('widget.escalating')} aria-label={t('widget.escalating')}>▲</span>}
            {canAct && <Button variant="ghost" className="!px-2 !py-0.5 text-xs" disabled={busy === i.id} onClick={() => void ack(i.id)}>{t('actions.ack')}</Button>}
          </li>
        ))}
      </ul>
    </div>
  );
}
