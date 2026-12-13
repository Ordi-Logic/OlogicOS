import { useTranslation } from 'react-i18next';
import { Button, HudPanel } from '@ologicos/sdk';
import { base, errText, post, useAction, useLive } from '../useOpnsense';

interface Cert { uuid: string; enabled: boolean; commonName: string | null; altNames: string[]; ca: string | null; challenge: string | null; status: 'ok' | 'pending' | 'error'; lastUpdate: string | null; daysLeft: number | null; estimated: boolean }
interface Account { uuid: string; enabled: boolean; name: string | null; email: string | null; ca: string | null }
interface Automation { uuid: string; enabled: boolean; name: string | null; type: string | null }
const WINDOW_DAYS = 90; // échelle visuelle de la barre

const tone = (c: Cert) => (c.status === 'error' || (c.daysLeft !== null && c.daysLeft < 3) ? 'danger' : c.daysLeft !== null && c.daysLeft < 14 ? 'warn' : c.status === 'pending' ? 'muted' : 'ok');
const barClass = { danger: 'bg-hud-danger', warn: 'bg-hud-warn', ok: 'bg-hud-ok', muted: 'bg-hud-muted' } as const;
const textClass = { danger: 'text-hud-danger', warn: 'text-hud-warn', ok: 'text-hud-ok', muted: 'text-hud-muted' } as const;

export default function Acme({ instanceId, canAct, onChanged }: { instanceId: string; canAct: boolean; onChanged: () => void }) {
  const { t, i18n } = useTranslation('mod:opnsense');
  const certs = useLive<{ certificates: Cert[] }>(instanceId, '/acme/certificates');
  const accounts = useLive<{ accounts: Account[] }>(instanceId, '/acme/accounts');
  const automations = useLive<{ automations: Automation[] }>(instanceId, '/acme/automations');
  const act = useAction();
  const b = `${base(instanceId)}/acme`;
  const after = () => { certs.reload(); onChanged(); };

  return (
    <div className="flex flex-col gap-4">
      {act.error && <p role="alert" className="text-sm text-hud-danger">{t('actionError', { code: errText(t, act.error) })}</p>}
      {act.done && <p role="status" className="text-sm text-hud-ok">{t(act.done)}</p>}
      <HudPanel title={t('acme.title')} actions={canAct && <Button disabled={act.busy} onClick={() => void act.run(async () => { await post(`${b}/renew-all`); after(); }, 'acme.renewStarted')}>{t('acme.renewAll')}</Button>}>
        {certs.error ? <p role="alert" className="text-sm text-hud-danger">{errText(t, certs.error)}</p>
          : !certs.data || certs.data.certificates.length === 0 ? <p className="text-sm text-hud-muted">{certs.loading ? t('loading') : t('none')}</p> : (
            <div className="overflow-auto"><table className="w-full text-left text-sm">
              <thead><tr className="hud-label"><th className="py-1 font-normal">{t('acme.commonName')}</th><th className="font-normal">{t('acme.altNames')}</th><th className="font-normal">{t('acme.ca')}</th><th className="font-normal">{t('acme.challenge')}</th><th className="font-normal">{t('acme.daysLeft')}</th><th className="font-normal">{t('acme.lastUpdate')}</th><th className="font-normal">{t('acme.enabled')}</th><th /></tr></thead>
              <tbody>{certs.data.certificates.map((c) => {
                const k = tone(c);
                const pct = c.daysLeft === null ? 0 : Math.max(0, Math.min(100, (c.daysLeft / WINDOW_DAYS) * 100));
                return (
                  <tr key={c.uuid} className="border-t border-hud-border/50 align-top" data-testid="opnsense-acme-row">
                    <td className="py-1">{c.commonName ?? '—'}</td>
                    <td className="max-w-48 break-all text-xs text-hud-muted">{c.altNames.join(', ') || '—'}</td>
                    <td>{c.ca ?? '—'}</td><td>{c.challenge ?? '—'}</td>
                    <td className="min-w-36">
                      <div role="meter" aria-valuemin={0} aria-valuemax={WINDOW_DAYS} aria-valuenow={c.daysLeft ?? 0} aria-label={t('acme.daysLeft')} className="h-1.5 w-full rounded bg-hud-border/50"><div className={`h-full rounded ${barClass[k]}`} style={{ width: `${pct}%` }} /></div>
                      <span className={`text-xs tabular-nums ${textClass[k]}`}>{c.status === 'error' ? t('acme.status.error') : c.daysLeft === null ? t(`acme.status.${c.status}`) : t('acme.daysValue', { count: c.daysLeft })}{c.estimated && c.daysLeft !== null ? ` ${t('acme.estimated')}` : ''}</span>
                    </td>
                    <td className="whitespace-nowrap text-xs text-hud-muted">{c.lastUpdate ? new Date(c.lastUpdate).toLocaleString(i18n.language) : '—'}</td>
                    <td><input type="checkbox" checked={c.enabled} disabled={!canAct || act.busy} aria-label={t('acme.toggle', { name: c.commonName ?? c.uuid.slice(0, 8) })} onChange={() => void act.run(async () => { await post(`${b}/certificates/${c.uuid}/toggle`, { enabled: !c.enabled }); after(); })} /></td>
                    <td className="text-right">{canAct && <Button className="!px-2 !py-0.5 text-xs" disabled={act.busy || !c.enabled} onClick={() => void act.run(async () => { await post(`${b}/certificates/${c.uuid}/renew`); after(); }, 'acme.renewStarted')}>{t('acme.renew')}</Button>}</td>
                  </tr>);
              })}</tbody></table></div>)}
      </HudPanel>
      <HudPanel title={t('acme.accounts')}>
        {!accounts.data || accounts.data.accounts.length === 0 ? <p className="text-sm text-hud-muted">{accounts.error ? errText(t, accounts.error) : t('none')}</p> : (
          <ul className="text-sm">{accounts.data.accounts.map((a) => <li key={a.uuid} className="flex gap-3 border-t border-hud-border/50 py-1 first:border-0"><span>{a.name ?? '—'}</span><span className="text-hud-muted">{a.ca ?? ''}</span><span className="text-hud-muted">{a.email ?? ''}</span></li>)}</ul>)}
      </HudPanel>
      <HudPanel title={t('acme.automations')}>
        {!automations.data || automations.data.automations.length === 0 ? <p className="text-sm text-hud-muted">{automations.error ? errText(t, automations.error) : t('none')}</p> : (
          <ul className="text-sm">{automations.data.automations.map((a) => <li key={a.uuid} className="flex gap-3 border-t border-hud-border/50 py-1 first:border-0"><span>{a.name ?? '—'}</span><span className="text-hud-muted">{a.type ?? ''}</span><span className={a.enabled ? 'text-hud-ok' : 'text-hud-muted'}>{a.enabled ? t('acme.enabled') : t('acme.disabled')}</span></li>)}</ul>)}
      </HudPanel>
    </div>
  );
}
