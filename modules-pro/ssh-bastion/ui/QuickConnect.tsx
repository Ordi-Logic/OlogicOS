// Connexion ad hoc : identifiants gardés en mémoire du composant, empreinte de clé d'hôte confirmée par l'utilisateur (épinglage obligatoire).
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError, Button, inputClass, useInstances } from '@ologicos/sdk';
import { MODULE_ID, base, parseQuick, type AdhocCreds, type OsType } from './api';

export default function QuickConnect({ initial = '', onConnect, onCancel }: { initial?: string; onConnect: (c: AdhocCreds) => void; onCancel: () => void }) {
  const { t } = useTranslation('mod:ssh-bastion');
  const [dest, setDest] = useState(initial);
  const [auth, setAuth] = useState<'password' | 'privateKey'>('password');
  const [secret, setSecret] = useState('');
  const [osType, setOsType] = useState<OsType>('linux');
  const [fp, setFp] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [from, setFrom] = useState(''); // instance (sur un satellite) dont le site ouvre la connexion ; vide = console maître
  const sites = (useInstances(MODULE_ID).data ?? []).filter((i) => i.enabled && i.satelliteId);
  const parsed = parseQuick(dest);
  const valid = !!parsed && secret.length > 0;

  const probe = async (e: FormEvent) => {
    e.preventDefault();
    if (!parsed) return;
    setBusy(true); setErr(null); setFp(null);
    try { setFp((await apiFetch<{ sha256: string }>(`${base}/hostkey`, { method: 'POST', json: { host: parsed.host, port: parsed.port, ...(from ? { instanceId: from } : {}) } })).sha256); }
    catch (x) { setErr(x instanceof ApiError ? x.message : 'error'); }
    setBusy(false);
  };
  const go = () => {
    if (!parsed || !fp) return;
    onConnect({ ...parsed, osType, hostKeySha256: fp, ...(from ? { fromInstanceId: from } : {}), ...(auth === 'password' ? { password: secret } : { privateKey: secret }) });
  };

  return (
    <form onSubmit={probe} className="flex flex-col gap-2 p-3" data-testid="ssh-quick-form" aria-label={t('quick.title')}>
      <h3 className="text-sm font-medium">{t('quick.title')}</h3>
      <input className={inputClass} aria-label={t('quick.dest')} placeholder="user@host:22" value={dest} onChange={(e) => { setDest(e.target.value); setFp(null); }} autoFocus />
      {dest && !parsed && <p className="text-xs text-hud-danger" role="alert">{t('quick.invalid')}</p>}
      {sites.length > 0 && (
        <select className={inputClass} aria-label={t('quick.from')} value={from} onChange={(e) => { setFrom(e.target.value); setFp(null); }}>
          <option value="">{t('quick.fromMaster')}</option>
          {sites.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
        </select>)}
      <div className="flex gap-2">
        <select className={inputClass} aria-label={t('quick.auth')} value={auth} onChange={(e) => { setAuth(e.target.value as 'password' | 'privateKey'); setSecret(''); }}>
          <option value="password">{t('quick.password')}</option><option value="privateKey">{t('quick.privateKey')}</option>
        </select>
        <select className={inputClass} aria-label={t('quick.os')} value={osType} onChange={(e) => setOsType(e.target.value as OsType)}>
          {(['linux', 'cisco-ios', 'cisco-aireos', 'freebsd'] as const).map((o) => <option key={o} value={o}>{t(`os.${o}`)}</option>)}
        </select>
      </div>
      {auth === 'password'
        ? <input className={inputClass} type="password" autoComplete="off" aria-label={t('quick.password')} value={secret} onChange={(e) => setSecret(e.target.value)} />
        : <textarea className={`${inputClass} h-20 font-mono text-xs`} autoComplete="off" aria-label={t('quick.privateKey')} value={secret} onChange={(e) => setSecret(e.target.value)} />}
      {err && <p className="text-xs text-hud-danger" role="alert">{t(`errors.${err}`, { defaultValue: err })}</p>}
      {fp && (
        <div className="rounded border border-hud-warn p-2 text-xs" role="status" data-testid="ssh-fp">
          <p>{t('quick.confirmFp')}</p><code className="break-all text-hud-primary">{fp}</code>
        </div>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onCancel}>{t('cancel')}</Button>
        {fp ? <Button type="button" variant="primary" onClick={go}>{t('quick.trustConnect')}</Button>
          : <Button type="submit" variant="primary" disabled={!valid || busy}>{t('quick.fetchFp')}</Button>}
      </div>
    </form>
  );
}
