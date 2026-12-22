import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, HudPanel, inputClass } from '@ologicos/sdk';
import { base, errText, post, put, useAction, useResource } from '../useCloudflare';
import ConfirmDialog from '../components/ConfirmDialog';

interface Settings { settings: Record<string, string>; dnssec: string; allowed: Record<string, string[]> }
type Pending = { kind: 'setting'; key: string; value: string } | { kind: 'purge' };

export default function ZoneTools({ instanceId, zone, canAct }: { instanceId: string; zone: string; canAct: boolean }) {
  const { t } = useTranslation('mod:cloudflare');
  const url = `${base(instanceId)}/zones/${encodeURIComponent(zone)}`;
  const { data, reload } = useResource<Settings>(`${url}/settings`);
  const [urls, setUrls] = useState('');
  const [pending, setPending] = useState<Pending | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const { run, busy, error } = useAction();

  const confirm = async () => {
    if (!pending) return;
    const p = pending;
    const ok = await run(async () => {
      if (p.kind === 'setting') await put(`${url}/settings/${p.key}`, { value: p.value });
      else {
        const list = urls.split(/\s+/).filter(Boolean);
        await post(`${url}/purge`, list.length ? { urls: list } : { everything: true });
      }
      return true;
    });
    setPending(null);
    if (ok) { setDone(p.kind === 'purge' ? t('zone.purged') : t('zone.saved')); if (p.kind === 'setting') reload(); else setUrls(''); }
  };

  return (
    <div className="flex flex-col gap-4" data-testid="cf-zone">
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      {done && <p role="status" className="text-sm text-hud-ok">{done}</p>}
      <HudPanel title={t('zone.settings')}>
        {data === null ? <p className="text-sm text-hud-muted">{t('loading')}</p> : data === undefined ? <p role="alert" className="text-sm text-hud-danger">{t('loadError')}</p> : (
          <ul className="flex flex-col gap-2 text-sm">
            {Object.entries(data.allowed).map(([key, values]) => (
              <li key={key} className="flex flex-wrap items-center justify-between gap-2">
                <span>{t(`zone.setting.${key}`)}</span>
                <select className={inputClass} aria-label={t(`zone.setting.${key}`)} disabled={!canAct || busy} value={data.settings[key] ?? ''} onChange={(e) => setPending({ kind: 'setting', key, value: e.target.value })}>
                  {data.settings[key] === undefined && <option value="">—</option>}
                  {values.map((v) => <option key={v} value={v}>{t(`zone.value.${v}`, { defaultValue: v })}</option>)}
                </select>
              </li>))}
            <li className="flex justify-between"><span>{t('zone.dnssec')}</span><span className={data.dnssec === 'active' ? 'text-hud-ok' : 'text-hud-muted'}>{data.dnssec}</span></li>
          </ul>)}
      </HudPanel>
      {canAct && (
        <HudPanel title={t('zone.cache')}>
          <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('zone.purgeUrls')}</span>
            <textarea className={inputClass} rows={3} value={urls} onChange={(e) => setUrls(e.target.value)} placeholder="https://example.com/style.css" /></label>
          <div className="mt-2 flex justify-end"><Button disabled={busy} onClick={() => setPending({ kind: 'purge' })}>{urls.trim() ? t('zone.purgeSome') : t('zone.purgeAll')}</Button></div>
        </HudPanel>)}
      {pending && (
        <ConfirmDialog busy={busy} title={t(pending.kind === 'purge' ? 'zone.confirmPurge' : 'zone.confirmSetting')}
          warning={pending.kind === 'purge' ? t(urls.trim() ? 'zone.confirmPurgeSome' : 'zone.confirmPurgeAll', { zone }) : t(pending.value === 'under_attack' ? 'zone.confirmUnderAttack' : 'zone.confirmSettingText', { setting: t(`zone.setting.${pending.key}`), value: t(`zone.value.${pending.value}`, { defaultValue: pending.value }) })}
          confirmLabel={t('zone.apply')} onConfirm={() => void confirm()} onCancel={() => setPending(null)} />)}
    </div>
  );
}
