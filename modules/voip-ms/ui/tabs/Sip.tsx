import { useTranslation } from 'react-i18next';
import type { Snapshot } from '../useVoipms';

export default function Sip({ snapshot }: { snapshot: Snapshot }) {
  const { t } = useTranslation('mod:voip-ms');
  if (!snapshot.sip.length) return <p className="text-sm text-hud-muted">{t('sip.empty')}</p>;
  return (
    <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(18rem,1fr))]" data-testid="voipms-sip">
      {snapshot.sip.map((a) => {
        const r = a.registrations[0];
        const color = a.registered === 'yes' ? 'text-hud-ok' : a.registered === 'no' ? 'text-hud-danger' : 'text-hud-muted';
        return (
          <article key={a.account} className="rounded-md border border-hud-border bg-hud-surface p-3" data-testid="voipms-sip-card">
            <header className="flex items-center justify-between gap-2">
              <h3 className="truncate text-hud-primary">{a.account}</h3>
              <span className={`flex items-center gap-1 text-xs ${color}`}><span aria-hidden className="inline-block h-2 w-2 rounded-full bg-current" />{t(`sip.${a.registered}`)}</span>
            </header>
            <p className="truncate text-xs text-hud-muted">{a.description || '—'} · {a.protocol}</p>
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
              <dt className="text-hud-muted">{t('sip.pop')}</dt><dd className="truncate">{r?.server || '—'}</dd>
              <dt className="text-hud-muted">{t('sip.ip')}</dt><dd className="truncate">{r ? `${r.ip}${r.port ? `:${r.port}` : ''}` : '—'}</dd>
              <dt className="text-hud-muted">{t('sip.userAgent')}</dt><dd className="truncate" title={r?.userAgent}>{r?.userAgent || a.deviceType || '—'}</dd>
            </dl>
          </article>
        );
      })}
    </div>
  );
}
