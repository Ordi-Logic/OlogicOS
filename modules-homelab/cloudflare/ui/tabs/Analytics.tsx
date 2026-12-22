import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { HudPanel, inputClass } from '@ologicos/sdk';
import { base, errText, fmtInt, useResource } from '../useCloudflare';

interface Report { hours: number; limited: boolean; total: number; byType: { key: string; count: number }[] | null; byResponseCode: { key: string; count: number }[] | null }

function Bars({ rows, lang, empty, locked }: { rows: { key: string; count: number }[] | null; lang: string; empty: string; locked: string }) {
  if (rows === null) return <p className="text-sm text-hud-muted" data-testid="cf-analytics-locked">{locked}</p>;
  const max = Math.max(1, ...rows.map((r) => r.count));
  if (rows.length === 0) return <p className="text-sm text-hud-muted">{empty}</p>;
  return (
    <ol className="flex flex-col gap-1.5 text-sm">
      {rows.map((r) => (
        <li key={r.key} className="flex flex-col gap-0.5">
          <span className="flex justify-between gap-2"><span>{r.key}</span><span className="tabular-nums text-hud-muted">{fmtInt(r.count, lang)}</span></span>
          <span className="h-1 overflow-hidden rounded-full bg-hud-border/60"><span className="block h-full rounded-full bg-hud-accent" style={{ width: `${(r.count / max) * 100}%` }} /></span>
        </li>))}
    </ol>
  );
}

export default function Analytics({ instanceId, zone }: { instanceId: string; zone: string }) {
  const { t, i18n } = useTranslation('mod:cloudflare');
  const [hours, setHours] = useState(24);
  const { data, error } = useResource<Report>(`${base(instanceId)}/zones/${encodeURIComponent(zone)}/analytics?hours=${hours}`);
  return (
    <div className="flex flex-col gap-4" data-testid="cf-analytics">
      <label className="flex w-48 flex-col gap-1 text-sm"><span className="hud-label">{t('analytics.period')}</span>
        <select className={inputClass} value={hours} onChange={(e) => setHours(Number(e.target.value))}>{[1, 6, 24, 72, 168].map((h) => <option key={h} value={h}>{t('analytics.hours', { count: h })}</option>)}</select></label>
      {data === null ? <p className="text-sm text-hud-muted">{t('loading')}</p> : data === undefined ? <p role="alert" className="text-sm text-hud-danger" data-testid="cf-analytics-error">{t('analytics.unavailable', { reason: errText(t, error) })}{error === 'FORBIDDEN' ? ` ${t('analytics.permissionHint')}` : ''}</p> : (
        <>
          {data.limited && <p role="status" className="text-sm text-hud-warn" data-testid="cf-analytics-limited">{t('analytics.limited', { hours: data.hours })}</p>}
          <div className="rounded-md border border-hud-border p-3"><p className="hud-label">{t('analytics.total')}</p><p className="mt-1 text-2xl tabular-nums text-hud-primary" data-testid="cf-analytics-total">{fmtInt(data.total, i18n.language)}</p></div>
          <div className="grid gap-4 md:grid-cols-2">
            <HudPanel title={t('analytics.byType')}><Bars rows={data.byType} lang={i18n.language} empty={t('none')} locked={t('analytics.planLocked')} /></HudPanel>
            <HudPanel title={t('analytics.byCode')}><Bars rows={data.byResponseCode} lang={i18n.language} empty={t('none')} locked={t('analytics.planLocked')} /></HudPanel>
          </div>
        </>)}
    </div>
  );
}
