import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@ologicos/sdk';
import { base, errText, post, useAction, useLive } from '../useOpnsense';
import type { Lookups } from '../proxyFields';
import EntityPanel from '../components/EntityPanel';
import SubNav from './SubNav';

const SUBS = ['certificates', 'accounts', 'validations', 'automations'] as const;
type Sub = (typeof SUBS)[number];
const WINDOW_DAYS = 90; // échelle visuelle de la barre
type Tone = 'danger' | 'warn' | 'ok' | 'muted';
interface Cert { uuid: string; commonName: string | null; altNames: string[]; ca: string | null; challenge: string | null; status: 'ok' | 'pending' | 'error'; lastUpdate: string | null; daysLeft: number | null; estimated: boolean; enabled: boolean }

const tone = (c: Cert): Tone => (c.status === 'error' || (c.daysLeft !== null && c.daysLeft < 3) ? 'danger' : c.daysLeft !== null && c.daysLeft < 14 ? 'warn' : c.status === 'pending' ? 'muted' : 'ok');
const barClass: Record<Tone, string> = { danger: 'bg-hud-danger', warn: 'bg-hud-warn', ok: 'bg-hud-ok', muted: 'bg-hud-muted' };
const textClass: Record<Tone, string> = { danger: 'text-hud-danger', warn: 'text-hud-warn', ok: 'text-hud-ok', muted: 'text-hud-muted' };

export default function Acme({ instanceId, canAct, onChanged }: { instanceId: string; canAct: boolean; onChanged: () => void }) {
  const { t, i18n } = useTranslation('mod:opnsense');
  const lookups = useLive<Lookups>(instanceId, '/acme/lookups');
  const [sub, setSub] = useState<Sub>('certificates');
  const [rev, setRev] = useState(0);
  const act = useAction();
  const b = `${base(instanceId)}/acme`;
  const mutated = () => { setRev((r) => r + 1); lookups.reload(); onChanged(); };

  const certCell = (r: Record<string, unknown>, c: { key: string }) => {
    const x = r as unknown as Cert;
    if (c.key === 'daysLeft') {
      const k = tone(x);
      const pct = x.daysLeft === null ? 0 : Math.max(0, Math.min(100, (x.daysLeft / WINDOW_DAYS) * 100));
      return (
        <div className="min-w-36">
          <div role="meter" aria-valuemin={0} aria-valuemax={WINDOW_DAYS} aria-valuenow={x.daysLeft ?? 0} aria-label={t('acme.daysLeft')} className="h-1.5 w-full rounded bg-hud-border/50"><div className={`h-full rounded ${barClass[k]}`} style={{ width: `${pct}%` }} /></div>
          <span className={`text-xs tabular-nums ${textClass[k]}`}>{x.status === 'error' ? t('acme.status.error') : x.daysLeft === null ? t(`acme.status.${x.status}`) : t('acme.daysValue', { count: x.daysLeft })}{x.estimated && x.daysLeft !== null ? ` ${t('acme.estimated')}` : ''}</span>
        </div>);
    }
    if (c.key === 'lastUpdate') return <span className="whitespace-nowrap text-xs text-hud-muted">{x.lastUpdate ? new Date(x.lastUpdate).toLocaleString(i18n.language) : '—'}</span>;
    if (c.key === 'altNames') return <span className="break-all text-xs text-hud-muted">{x.altNames.join(', ') || '—'}</span>;
    return undefined;
  };

  return (
    <div className="flex flex-col gap-4">
      {act.error && <p role="alert" className="text-sm text-hud-danger">{t('actionError', { code: errText(t, act.error) })}</p>}
      {act.done && <p role="status" className="text-sm text-hud-ok">{t(act.done)}</p>}
      <SubNav plugin="acme" items={SUBS} value={sub} onChange={setSub} />
      <EntityPanel key={sub} instanceId={instanceId} plugin="acme" seg={sub} listKey={sub} title={t(`sub.acme.${sub}`)} canAct={canAct} lookups={lookups.data}
        toggle={sub === 'certificates'} onMutated={mutated} 
        {...(sub === 'certificates' ? {
          createVia: 'issue', cellRender: certCell,
          cols: [{ key: 'commonName' }, { key: 'altNames' }, { key: 'ca' }, { key: 'challenge' }, { key: 'daysLeft' }, { key: 'lastUpdate' }],
          header: canAct && <Button disabled={act.busy} onClick={() => void act.run(async () => { await post(`${b}/renew-all`); mutated(); }, 'acme.renewStarted')}>{t('acme.renewAll')}</Button>,
          rowExtra: (r: { uuid: string; enabled?: boolean }) => <Button className="!px-2 !py-0.5 text-xs" disabled={act.busy || r.enabled === false} onClick={() => void act.run(async () => { await post(`${b}/certificates/${r.uuid}/renew`); mutated(); }, 'acme.renewStarted')}>{t('acme.renew')}</Button>,
        } : {})}
        {...(sub === 'accounts' ? { rowExtra: (r: { uuid: string }) => <Button className="!px-2 !py-0.5 text-xs" disabled={act.busy} onClick={() => void act.run(async () => { await post(`${b}/accounts/${r.uuid}/register`); mutated(); }, 'acme.registered')}>{t('acme.register')}</Button> } : {})} />
    </div>
  );
}
