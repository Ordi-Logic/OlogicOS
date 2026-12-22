import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, HudPanel } from '@ologicos/sdk';
import { base, errText, post, useAction, useResource, type Ddns as DdnsState } from '../useCloudflare';

const tone: Record<string, string> = { updated: 'text-hud-ok', unchanged: 'text-hud-primary', would_update: 'text-hud-warn', failed: 'text-hud-danger', not_found: 'text-hud-danger', ip_unavailable: 'text-hud-warn' };

export default function Ddns({ instanceId, canAct }: { instanceId: string; canAct: boolean }) {
  const { t, i18n } = useTranslation('mod:cloudflare');
  const { data, reload } = useResource<{ enabled: boolean; last: DdnsState | null }>(`${base(instanceId)}/ddns`);
  const [shown, setShown] = useState<DdnsState | null>(null);
  const { run, busy, error } = useAction();
  const exec = async (dryRun: boolean) => {
    const r = await run(() => post<DdnsState>(`${base(instanceId)}/ddns/run`, { dryRun }));
    if (r) { setShown({ ...r, ts: new Date().toISOString() }); if (!dryRun) reload(); }
  };
  const last = shown ?? data?.last ?? null;
  return (
    <div className="flex flex-col gap-4" data-testid="cf-ddns">
      {data && !data.enabled && <p className="text-sm text-hud-warn">{t('ddns.disabled')}</p>}
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      <HudPanel title={t('ddns.title')} actions={canAct ? <><Button disabled={busy} onClick={() => void exec(true)}>{t('ddns.check')}</Button><Button variant="primary" disabled={busy} onClick={() => void exec(false)}>{t('ddns.run')}</Button></> : undefined}>
        {!last ? <p className="text-sm text-hud-muted">{t('ddns.never')}</p> : (
          <>
            <p className="mb-2 text-sm">{t('ddns.ip')} <span className="tabular-nums text-hud-primary" data-testid="cf-ddns-ip">{last.ip.ipv4 ?? last.ip.ipv6 ?? '—'}</span>{last.ip.ipv4 && last.ip.ipv6 ? ` · ${last.ip.ipv6}` : ''} <span className="text-xs text-hud-muted">({new Date(last.ts).toLocaleString(i18n.language)})</span></p>
            {last.error && <p className="text-sm text-hud-danger">{errText(t, last.error)}</p>}
            <ul className="text-sm">
              {last.results.map((r) => (
                <li key={`${r.name}/${r.type}`} className="flex flex-wrap justify-between gap-2 border-t border-hud-border/50 py-1" data-testid="cf-ddns-row">
                  <span>{r.name} <span className="text-hud-muted">{r.type}</span></span>
                  <span className={tone[r.status] ?? 'text-hud-muted'}>{t(`ddns.status.${r.status}`, { defaultValue: r.status })}{r.from ? ` (${r.from} → ${r.ip})` : ''}{r.code ? ` · ${errText(t, r.code)}` : ''}</span>
                </li>))}
            </ul>
          </>)}
      </HudPanel>
    </div>
  );
}
