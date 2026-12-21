import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ApiError, apiFetch, replaceSession, useAuth } from '../../auth/session';
import { Button, Modal, inputClass } from '../../components/ui';
import { Icon } from '../../components/Icon';
import type { User } from '../../types';
import { Field, Notice, Section, errText } from '../system/shared';

interface SetupData { qrCodeDataUrl: string; manualSecret: string; otpauthUri: string }
interface Device { id: string; deviceLabel: string; ipAddress: string | null; createdAt: string; lastUsedAt: string; expiresAt: string; current: boolean }
const QK = ['trusted-devices'];

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url);
}

/** Assistant d'activation : QR + clé manuelle → premier code → 8 codes de secours (affichés une seule fois). */
function EnableWizard({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [copied, setCopied] = useState<'secret' | 'codes' | null>(null);
  const setup = useQuery({ queryKey: ['2fa-setup'], queryFn: () => apiFetch<SetupData>('/api/auth/2fa/setup', { method: 'POST' }), staleTime: Infinity, gcTime: 0, retry: false });
  const verify = useMutation({
    mutationFn: () => apiFetch<{ backupCodes: string[]; accessToken: string; user: User }>('/api/auth/2fa/verify-setup', { method: 'POST', json: { code } }),
    onSuccess: (r) => { replaceSession(r.accessToken, r.user); setCodes(r.backupCodes); void qc.invalidateQueries({ queryKey: QK }); },
  });
  const copy = async (what: 'secret' | 'codes', text: string) => { try { await navigator.clipboard.writeText(text); setCopied(what); } catch { /* presse-papiers indisponible */ } };

  return (
    <Modal title={t('system.profile.twoFactor.wizardTitle')} onClose={codes ? onClose : onClose}>
      {codes ? (
        <div className="flex flex-col gap-3">
          <Notice kind="ok">{t('system.profile.twoFactor.enabledOk')}</Notice>
          <p className="text-xs text-hud-warn">{t('system.profile.twoFactor.codesWarning')}</p>
          <ul className="grid grid-cols-2 gap-2 rounded-md border border-hud-border p-3 font-mono text-sm">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void copy('codes', codes.join('\n'))}><Icon name="copy" size={15} />{copied === 'codes' ? t('system.profile.twoFactor.copied') : t('system.profile.twoFactor.copyCodes')}</Button>
            <Button onClick={() => download('ologicos-backup-codes.txt', `OlogicOS — ${t('system.profile.twoFactor.backupCodes')}\n\n${codes.join('\n')}\n`)}><Icon name="download" size={15} />{t('system.profile.twoFactor.downloadCodes')}</Button>
          </div>
          <div className="flex justify-end"><Button variant="primary" onClick={onClose}>{t('system.profile.twoFactor.done')}</Button></div>
        </div>
      ) : (
        <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (/^\d{6}$/.test(code)) verify.mutate(); }}>
          <p className="text-xs text-hud-muted">{t('system.profile.twoFactor.scan')}</p>
          {setup.isLoading && <p className="text-sm text-hud-muted">{t('common.loading')}</p>}
          {setup.isError && <Notice kind="error">{errText(t, setup.error)}</Notice>}
          {setup.data && (
            <>
              <img src={setup.data.qrCodeDataUrl} alt={t('system.profile.twoFactor.qrAlt')} className="mx-auto h-48 w-48 rounded-md bg-white p-2" />
              <Field label={t('system.profile.twoFactor.manualKey')}>
                <div className="flex gap-2"><input readOnly className={`${inputClass} font-mono`} value={setup.data.manualSecret} onFocus={(e) => e.currentTarget.select()} />
                  <Button type="button" onClick={() => void copy('secret', setup.data!.manualSecret)}><Icon name="copy" size={15} />{copied === 'secret' ? t('system.profile.twoFactor.copied') : t('system.profile.twoFactor.copy')}</Button></div>
              </Field>
              <Field label={t('system.profile.twoFactor.firstCode')}>
                <input className={`${inputClass} text-center font-mono tracking-widest`} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus />
              </Field>
            </>
          )}
          {verify.isError && <Notice kind="error">{t('system.profile.twoFactor.badCode')}</Notice>}
          <div className="flex justify-end gap-2"><Button type="button" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" variant="primary" disabled={!setup.data || code.length !== 6 || verify.isPending}>{t('system.profile.twoFactor.activate')}</Button></div>
        </form>
      )}
    </Modal>
  );
}

function DisableDialog({ onClose, duo = false }: { onClose: () => void; duo?: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [password, setPassword] = useState(''); const [code, setCode] = useState('');
  const off = useMutation({
    mutationFn: () => apiFetch<{ user: User }>(duo ? '/api/auth/2fa/duo/disable' : '/api/auth/2fa/disable', { method: 'POST', json: { password, code: code.trim() } }),
    onSuccess: (r) => { useAuth.getState().setUser(r.user); void qc.invalidateQueries({ queryKey: QK }); onClose(); },
  });
  return (
    <Modal title={duo ? t('system.profile.twoFactor.duoDisableTitle') : t('system.profile.twoFactor.disableTitle')} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (password && code.trim()) off.mutate(); }}>
        <p className="text-xs text-hud-muted">{duo ? t('system.profile.twoFactor.duoDisableHint') : t('system.profile.twoFactor.disableHint')}</p>
        <Field label={t('system.profile.currentPassword')}><input type="password" className={inputClass} value={password} autoComplete="current-password" maxLength={512} onChange={(e) => setPassword(e.target.value)} autoFocus /></Field>
        <Field label={t('system.profile.twoFactor.codeOrBackup')}><input className={`${inputClass} font-mono`} value={code} autoComplete="one-time-code" maxLength={16} onChange={(e) => setCode(e.target.value)} /></Field>
        {off.isError && <Notice kind="error">{t('system.profile.twoFactor.disableFailed')}</Notice>}
        <div className="flex justify-end gap-2"><Button type="button" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" variant="danger" disabled={!password || !code.trim() || off.isPending}>{t('system.profile.twoFactor.disable')}</Button></div>
      </form>
    </Modal>
  );
}

interface DuoSetup { mode: 'enroll' | 'push'; activationUrl?: string; qrCodeDataUrl?: string }
interface DuoStatus { status: 'pending' | 'deny' | 'success'; backupCodes?: string[] | null; accessToken?: string; user?: User }

/** Assistant Duo Mobile : QR d'activation (ou push de confirmation) ; l'activation est détectée par interrogation. */
function DuoWizard({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [codes, setCodes] = useState<string[] | null>(null);
  const [done, setDone] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const setup = useQuery({ queryKey: ['duo-setup'], queryFn: () => apiFetch<DuoSetup>('/api/auth/2fa/duo/setup', { method: 'POST' }), staleTime: Infinity, gcTime: 0, retry: false });
  useQuery({
    queryKey: ['duo-status'], enabled: setup.isSuccess && !done && !problem, gcTime: 0, retry: false, refetchInterval: 2000,
    queryFn: async () => {
      try {
        const r = await apiFetch<DuoStatus>('/api/auth/2fa/duo/status');
        if (r.status === 'success') { replaceSession(r.accessToken!, r.user!); setCodes(r.backupCodes ?? null); setDone(true); void qc.invalidateQueries({ queryKey: QK }); }
        else if (r.status === 'deny') setProblem(t('system.profile.twoFactor.duoDenied'));
        return r;
      } catch (err) {
        setProblem(err instanceof ApiError && err.status === 410 ? t('system.profile.twoFactor.duoExpired') : t('system.profile.twoFactor.duoUnavailable'));
        return null;
      }
    },
  });
  const setupError = setup.error instanceof ApiError && setup.error.code === 'duo_disabled' ? t('system.profile.twoFactor.duoDisabledByAdmin') : setup.isError ? t('system.profile.twoFactor.duoUnavailable') : null;
  return (
    <Modal title={t('system.profile.twoFactor.duoWizardTitle')} onClose={onClose}>
      <div className="flex flex-col gap-3">
        {done ? (
          <>
            <Notice kind="ok">{t('system.profile.twoFactor.duoEnabledOk')}</Notice>
            {codes && (<>
              <p className="text-xs text-hud-warn">{t('system.profile.twoFactor.duoNoOtherFactor')}</p>
              <ul className="grid grid-cols-2 gap-1 rounded-md border border-hud-border bg-hud-bg/40 p-3 font-mono text-sm">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
              <div className="flex gap-2"><Button onClick={() => download('ologicos-backup-codes.txt', `OlogicOS — ${t('system.profile.twoFactor.backupCodes')}\n\n${codes.join('\n')}\n`)}><Icon name="download" size={15} />{t('system.profile.twoFactor.downloadCodes')}</Button></div>
            </>)}
            <div className="flex justify-end"><Button variant="primary" onClick={onClose}>{t('system.profile.twoFactor.done')}</Button></div>
          </>
        ) : (
          <>
            {setupError ?? problem ? <Notice kind="error">{setupError ?? problem}</Notice> : setup.isPending ? <p className="text-sm text-hud-muted">{t('common.loading')}</p> : setup.data?.mode === 'enroll' ? (
              <>
                <p className="text-xs text-hud-muted">{t('system.profile.twoFactor.duoScan')}</p>
                <img src={setup.data.qrCodeDataUrl} alt={t('system.profile.twoFactor.qrAlt')} className="mx-auto h-48 w-48 rounded-md bg-white p-2" />
                {setup.data.activationUrl && /^https:\/\//.test(setup.data.activationUrl) && <a className="text-xs text-hud-accent hover:underline" href={setup.data.activationUrl} target="_blank" rel="noreferrer noopener">{t('system.profile.twoFactor.duoActivationLink')}</a>}
                <p className="text-sm text-hud-muted" role="status">{t('system.profile.twoFactor.duoWaiting')}</p>
              </>
            ) : <p className="text-sm text-hud-muted" role="status">{t('system.profile.twoFactor.duoPushScan')}</p>}
            <div className="flex justify-end"><Button type="button" onClick={onClose}>{t('common.cancel')}</Button></div>
          </>
        )}
      </div>
    </Modal>
  );
}

function TrustedDevices() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const { data = [], isLoading } = useQuery({ queryKey: QK, queryFn: () => apiFetch<Device[]>('/api/auth/2fa/trusted-devices') });
  const refresh = () => void qc.invalidateQueries({ queryKey: QK });
  const revoke = useMutation({ mutationFn: (id: string) => apiFetch(`/api/auth/2fa/trusted-devices/${id}`, { method: 'DELETE' }), onSuccess: refresh });
  const revokeAll = useMutation({ mutationFn: () => apiFetch('/api/auth/2fa/trusted-devices', { method: 'DELETE' }), onSuccess: refresh });
  const when = (v: string) => new Date(v).toLocaleString(i18n.language);
  return (
    <Section title={t('system.profile.twoFactor.devicesTitle')} hint={t('system.profile.twoFactor.devicesHint')}>
      {isLoading ? <p className="text-sm text-hud-muted">{t('common.loading')}</p>
        : data.length === 0 ? <p className="text-sm text-hud-muted">{t('system.profile.twoFactor.noDevices')}</p>
        : (
          <>
            <div className="overflow-auto">
              <table className="w-full text-sm">
                <thead><tr className="hud-label text-left">{['device', 'ip', 'lastUsed', 'expires'].map((c) => <th key={c} className="px-2 py-1.5 font-normal first:pl-0">{t(`system.profile.twoFactor.col.${c}`)}</th>)}<th /></tr></thead>
                <tbody>{data.map((d) => (
                  <tr key={d.id} className="border-t border-hud-border/60">
                    <td className="py-2 pr-2">{d.deviceLabel}{d.current && <span className="ml-1 text-xs text-hud-ok">({t('system.profile.twoFactor.thisDevice')})</span>}</td>
                    <td className="px-2 text-xs">{d.ipAddress ?? '—'}</td>
                    <td className="px-2 text-xs text-hud-muted">{when(d.lastUsedAt)}</td>
                    <td className="px-2 text-xs text-hud-muted">{when(d.expiresAt)}</td>
                    <td className="pl-2 text-right"><Button disabled={revoke.isPending} onClick={() => revoke.mutate(d.id)} aria-label={`${t('system.profile.twoFactor.revoke')} ${d.deviceLabel}`}>{t('system.profile.twoFactor.revoke')}</Button></td>
                  </tr>))}</tbody>
              </table>
            </div>
            <div><Button variant="danger" disabled={revokeAll.isPending} onClick={() => revokeAll.mutate()}>{t('system.profile.twoFactor.revokeAll')}</Button></div>
          </>
        )}
    </Section>
  );
}

export default function SecuritySection() {
  const { t } = useTranslation();
  const user = useAuth((s) => s.user)!;
  const [dialog, setDialog] = useState<'enable' | 'disable' | 'duo' | 'duo-off' | null>(null);
  const on = user.totpEnabled ?? user.twoFactorEnabled === true;
  const duoOn = user.duoEnabled === true;
  const anyOn = user.twoFactorEnabled === true || on || duoOn;
  return (
    <>
      <Section title={t('system.profile.twoFactor.title')} hint={t('system.profile.twoFactor.hint')}>
        {user.mustSetup2fa && <Notice kind="error">{t('system.profile.twoFactor.required')}</Notice>}
        <div className="flex items-center gap-3">
          <span className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-xs ${on ? 'border-hud-ok text-hud-ok' : 'border-hud-border text-hud-muted'}`}><Icon name="shield" size={13} />{on ? t('system.profile.twoFactor.statusOn') : t('system.profile.twoFactor.statusOff')}</span>
          {on ? <Button variant="danger" onClick={() => setDialog('disable')}>{t('system.profile.twoFactor.disable')}</Button>
            : <Button variant="primary" onClick={() => setDialog('enable')}>{t('system.profile.twoFactor.enable')}</Button>}
        </div>
      </Section>
      {(user.duoAvailable || duoOn) && (
        <Section title={t('system.profile.twoFactor.duoTitle')} hint={t('system.profile.twoFactor.duoHint')}>
          <div className="flex items-center gap-3">
            <span className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-xs ${duoOn ? 'border-hud-ok text-hud-ok' : 'border-hud-border text-hud-muted'}`}><Icon name="shield" size={13} />{duoOn ? t('system.profile.twoFactor.duoStatusOn') : t('system.profile.twoFactor.duoStatusOff')}</span>
            {duoOn ? <Button variant="danger" onClick={() => setDialog('duo-off')}>{t('system.profile.twoFactor.duoDisable')}</Button>
              : <Button variant="primary" onClick={() => setDialog('duo')}>{t('system.profile.twoFactor.duoEnable')}</Button>}
          </div>
        </Section>
      )}
      {anyOn && <TrustedDevices />}
      {dialog === 'enable' && <EnableWizard onClose={() => setDialog(null)} />}
      {dialog === 'disable' && <DisableDialog onClose={() => setDialog(null)} />}
      {dialog === 'duo' && <DuoWizard onClose={() => setDialog(null)} />}
      {dialog === 'duo-off' && <DisableDialog duo onClose={() => setDialog(null)} />}
    </>
  );
}
