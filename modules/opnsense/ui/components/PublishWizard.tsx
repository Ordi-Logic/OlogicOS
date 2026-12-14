import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass } from '@ologicos/sdk';
import { base, errText, post, useAction, useLive } from '../useOpnsense';
import { lkList, type Lookups } from '../proxyFields';
import { fieldErrors } from './EntityDrawer';

interface Result { created: Record<string, string>; applied: boolean; certificate?: { uuid: string; issuance?: string } }
const DOMAIN = /^(?=.{1,60}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

/** « Publier un service web en 1 étape » : Real Server + Backend + ACL Host (+ certificat ACME) puis configtest et reconfigure. */
export default function PublishWizard({ instanceId, lookups, frontends, hasAcme, onDone, onCancel }: {
  instanceId: string; lookups: Lookups | null; frontends: { uuid: string; name: string | null }[]; hasAcme: boolean; onDone: () => void; onCancel: () => void;
}) {
  const { t } = useTranslation('mod:opnsense');
  const acme = useLive<Lookups>(hasAcme ? instanceId : undefined, '/acme/lookups');
  const act = useAction();
  const [v, setV] = useState({ domain: '', backendIp: '', backendPort: '80', frontendUuid: '', sslEnabled: false, sslVerify: false, healthCheckUuid: '', cert: false, account: '', validationMethod: '', altNames: '' });
  const [res, setRes] = useState<Result | null>(null);
  const port = Number(v.backendPort);
  const valid = DOMAIN.test(v.domain) && v.backendIp.trim() !== '' && Number.isInteger(port) && port >= 1 && port <= 65535 && v.frontendUuid !== '' && (!v.cert || (v.account !== '' && v.validationMethod !== ''));
  const set = <K extends keyof typeof v>(k: K, x: (typeof v)[K]) => setV((p) => ({ ...p, [k]: x }));
  const tag = `ologicos-${v.domain.toLowerCase()}`;
  const sans = v.altNames.split(/[\s,]+/).filter(Boolean);

  const submit = () => void act.run(async () => {
    const body = {
      domain: v.domain.toLowerCase(), backendIp: v.backendIp.trim(), backendPort: port, frontendUuid: v.frontendUuid, sslEnabled: v.sslEnabled, sslVerify: v.sslEnabled && v.sslVerify,
      ...(v.healthCheckUuid ? { healthCheckUuid: v.healthCheckUuid } : {}),
      ...(v.cert ? { acme: { account: v.account, validationMethod: v.validationMethod, ...(sans.length ? { altNames: sans } : {}) } } : {}),
    };
    setRes(await post<Result>(`${base(instanceId)}/haproxy/publish`, body));
    onDone();
  });
  const out = act.details.length ? fieldErrors(act.details).other.join('\n') || act.details.join('\n') : '';
  const row = (label: string, ctl: React.ReactNode) => <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{label}</span>{ctl}</label>;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-hud-bg/70 p-4" role="presentation">
      <div role="dialog" aria-modal="true" aria-label={t('wizard.title')} data-testid="opnsense-wizard" className="flex max-h-full w-full max-w-xl flex-col gap-3 overflow-auto rounded-md border border-hud-border bg-hud-surface p-4 shadow-hud-glow">
        <h3 className="text-hud-primary">{t('wizard.title')}</h3>
        {res ? (
          <div className="flex flex-col gap-2 text-sm" role="status" data-testid="opnsense-wizard-done">
            <p className="text-hud-ok">{res.applied ? t('wizard.done') : t('wizard.doneNotApplied')}</p>
            <ul className="list-inside list-disc text-hud-muted">{Object.keys(res.created).map((k) => <li key={k}>{t(`wizard.obj.${k}`)} — {tag}</li>)}</ul>
            {res.certificate && <p>{t('wizard.certRequested')} {res.certificate.issuance === 'started' ? t('wizard.issuanceStarted') : t('wizard.issuanceFailed', { code: errText(t, res.certificate.issuance ?? 'error') })}</p>}
            <div className="flex justify-end"><Button variant="primary" onClick={onCancel}>{t('wizard.close')}</Button></div>
          </div>) : (
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (valid && !act.busy) submit(); }}>
            <p className="text-xs text-hud-muted">{t('wizard.intro')}</p>
            {row(t('fields.domain'), <input className={inputClass} aria-label={t('fields.domain')} value={v.domain} onChange={(e) => set('domain', e.target.value)} placeholder="app.example.org" />)}
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">{row(t('fields.backendIp'), <input className={inputClass} aria-label={t('fields.backendIp')} value={v.backendIp} onChange={(e) => set('backendIp', e.target.value)} />)}</div>
              {row(t('fields.port'), <input className={inputClass} aria-label={t('fields.port')} type="number" min={1} max={65535} value={v.backendPort} onChange={(e) => set('backendPort', e.target.value)} />)}
            </div>
            {row(t('fields.frontendUuid'), <select className={inputClass} aria-label={t('fields.frontendUuid')} value={v.frontendUuid} onChange={(e) => set('frontendUuid', e.target.value)}><option value="">—</option>{frontends.map((f) => <option key={f.uuid} value={f.uuid}>{f.name ?? f.uuid}</option>)}</select>)}
            {row(t('fields.healthCheck'), <select className={inputClass} aria-label={t('fields.healthCheck')} value={v.healthCheckUuid} onChange={(e) => set('healthCheckUuid', e.target.value)}><option value="">—</option>{lkList(lookups, 'healthchecks').map((h) => <option key={h.uuid} value={h.uuid}>{h.name}</option>)}</select>)}
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.sslEnabled} onChange={(e) => set('sslEnabled', e.target.checked)} />{t('fields.sslBackend')}</label>
            {v.sslEnabled && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.sslVerify} onChange={(e) => set('sslVerify', e.target.checked)} />{t('fields.sslVerify')}</label>}
            {hasAcme && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.cert} onChange={(e) => set('cert', e.target.checked)} />{t('wizard.requestCert')}</label>}
            {hasAcme && v.cert && (<>
              {row(t('fields.account'), <select className={inputClass} aria-label={t('fields.account')} value={v.account} onChange={(e) => set('account', e.target.value)}><option value="">—</option>{lkList(acme.data, 'accounts').map((a) => <option key={a.uuid} value={a.uuid}>{a.name}</option>)}</select>)}
              {row(t('fields.validationMethod'), <select className={inputClass} aria-label={t('fields.validationMethod')} value={v.validationMethod} onChange={(e) => set('validationMethod', e.target.value)}><option value="">—</option>{lkList(acme.data, 'validations').map((a) => <option key={a.uuid} value={a.uuid}>{a.name}</option>)}</select>)}
              {row(t('fields.altNames'), <input className={inputClass} aria-label={t('fields.altNames')} value={v.altNames} onChange={(e) => set('altNames', e.target.value)} />)}</>)}
            {valid && <div className="rounded border border-hud-border p-2 text-xs text-hud-muted" data-testid="opnsense-wizard-preview"><p className="hud-label mb-1">{t('wizard.preview')}</p>
              <ul className="list-inside list-disc"><li>{t('wizard.obj.server')} — {tag} → {v.backendIp}:{port}</li><li>{t('wizard.obj.backend')} — {tag}</li><li>{t('wizard.obj.acl')} — {v.domain.toLowerCase()}</li><li>{t('wizard.obj.action')} — {tag}</li>{v.cert && <li>{t('wizard.obj.certificate')} — {v.domain.toLowerCase()}</li>}</ul></div>}
            {act.error && <p role="alert" className="text-sm text-hud-danger" data-testid="opnsense-wizard-error">{act.error === 'CONFIGTEST_FAILED' ? t('haproxy.configtestFailed') : act.error === 'EXISTS' ? t('wizard.exists') : t('actionError', { code: errText(t, act.error) })}</p>}
            {out && <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded border border-hud-border p-2 text-xs">{out}</pre>}
            <div className="flex justify-end gap-2"><Button type="button" onClick={onCancel}>{t('cancel')}</Button><Button type="submit" variant="primary" disabled={!valid || act.busy}>{t('wizard.publish')}</Button></div>
          </form>)}
      </div>
    </div>
  );
}
