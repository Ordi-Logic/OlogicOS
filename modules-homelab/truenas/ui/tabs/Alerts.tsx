import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@ologicos/sdk';
import { base, errText, post, useAction, type AlertItem } from '../useTruenas';

const tone = { critical: 'border-hud-danger text-hud-danger', warning: 'border-hud-warn text-hud-warn', info: 'border-hud-border text-hud-muted' } as const;

export default function Alerts({ instanceId, alerts, canAct, onChanged }: { instanceId: string; alerts: AlertItem[]; canAct: boolean; onChanged: () => void }) {
  const { t, i18n } = useTranslation('mod:truenas');
  const { run, busy, error } = useAction();
  const [showDismissed, setShowDismissed] = useState(false);
  const shown = alerts.filter((a) => showDismissed || !a.dismissed);
  const toggle = async (a: AlertItem) => { await run(() => post(`${base(instanceId)}/alerts/${a.dismissed ? 'restore' : 'dismiss'}`, { alertId: a.id })); onChanged(); };
  return (
    <section>
      <div className="mb-2 flex items-center gap-4">
        <h3 className="text-hud-primary">{t('alerts.title')}</h3>
        <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={showDismissed} onChange={(e) => setShowDismissed(e.target.checked)} />{t('alerts.showDismissed')}</label>
      </div>
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      {shown.length === 0 ? <p className="text-sm text-hud-muted">{t('alerts.none')}</p> : (
        <ul className="flex flex-col gap-2">
          {shown.map((a) => (
            <li key={a.id} className={`flex items-start justify-between gap-3 rounded-md border bg-hud-surface p-2 text-sm ${tone[a.level]} ${a.dismissed ? 'opacity-60' : ''}`} data-testid="truenas-alert">
              <div className="min-w-0">
                <span className="mr-2 text-xs font-semibold uppercase">{t(`alerts.level.${a.level}`)}</span>
                <span className="break-words text-hud-text">{a.message}</span>
                {a.datetime && <span className="ml-2 text-xs text-hud-muted">{new Date(a.datetime).toLocaleString(i18n.language)}</span>}
              </div>
              {canAct && <Button disabled={busy} onClick={() => void toggle(a)}>{a.dismissed ? t('alerts.restore') : t('alerts.dismiss')}</Button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
