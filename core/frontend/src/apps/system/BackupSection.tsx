import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { apiDownload, apiFetch, ApiError } from '../../auth/session';
import { Button, inputClass } from '../../components/ui';
import { Field, Notice, Section, errText, formatBytes, useSaveSettings, useSettings, type Settings } from './shared';
import { NumberInput, inRange } from './NumberInput';
import { useDraft } from './useDraft';

const MASK = '********';
const MIN_PASSPHRASE = 12;
const QK = ['system-backup'];

interface BackupStatus {
  running: boolean; lastSuccessAt: string | null; lastError: string | null; lastFile: string | null; lastSize: number | null;
  destinations: { ref: string; name: string; type: string }[];
}

const errKey = (e: unknown) => (e instanceof ApiError ? e.message : 'generic');

function Status({ status, dirty }: { status: BackupStatus; dirty: boolean }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const run = useMutation({ mutationFn: () => apiFetch('/api/system/backup/run', { method: 'POST' }), onSettled: () => qc.invalidateQueries({ queryKey: QK }) });
  const failure = (code: string) => t(`system.backup.errors.${code}`, { defaultValue: t('system.backup.errors.generic') });
  return (
    <Section title={t('system.backup.status')}>
      <p className="text-sm">
        {status.lastSuccessAt
          ? t('system.backup.lastSuccess', { date: new Date(status.lastSuccessAt).toLocaleString(i18n.language), file: status.lastFile, size: formatBytes(status.lastSize ?? 0) })
          : <span className="text-hud-warn">{t('system.backup.never')}</span>}
      </p>
      {status.lastError && <Notice kind="error">{failure(status.lastError)}</Notice>}
      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={run.isPending || status.running || dirty} onClick={() => run.mutate()}>{run.isPending || status.running ? t('system.backup.running') : t('system.backup.runNow')}</Button>
        {run.isSuccess && <Notice kind="ok">{t('system.backup.done')}</Notice>}
        {run.isError && <Notice kind="error">{failure(errKey(run.error))}</Notice>}
      </div>
    </Section>
  );
}

function Download() {
  const { t } = useTranslation();
  const [passphrase, setPassphrase] = useState('');
  const download = useMutation({
    mutationFn: () => apiDownload('/api/system/backup/download', { passphrase }),
    onSuccess: ({ blob, filename }) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = filename; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setPassphrase('');
    },
  });
  return (
    <Section title={t('system.backup.download')} hint={t('system.backup.downloadHint')}>
      <Field label={t('system.backup.downloadPassphrase')}><input type="password" autoComplete="new-password" className={inputClass} value={passphrase} maxLength={256} onChange={(e) => setPassphrase(e.target.value)} /></Field>
      <div className="flex items-center gap-3">
        <Button disabled={passphrase.length < MIN_PASSPHRASE || download.isPending} onClick={() => download.mutate()}>{download.isPending ? t('system.backup.running') : t('system.backup.downloadAction')}</Button>
        {download.isError && <Notice kind="error">{t('system.backup.errors.generic')}</Notice>}
      </div>
    </Section>
  );
}

export default function BackupSection() {
  const { t } = useTranslation();
  const { data } = useSettings();
  const { data: status } = useQuery({ queryKey: QK, queryFn: () => apiFetch<BackupStatus>('/api/system/backup'), refetchInterval: 30_000 });
  const save = useSaveSettings();
  const b = useDraft<Settings['backup']>(data?.settings.backup);
  if (!data || !b.draft || !status) return <p className="text-sm text-hud-muted">{t('common.loading')}</p>;
  const d = b.draft;
  const dirty = Object.keys(b.diff()).length > 0;
  const weak = d.passphrase !== '' && d.passphrase !== MASK && d.passphrase.length < MIN_PASSPHRASE;
  const valid = !weak && inRange(d.intervalHours, 1, 720) && inRange(d.retention, 1, 100) && (!d.enabled || (!!d.destination && !!d.passphrase));
  return (
    <>
      <form onSubmit={(e) => { e.preventDefault(); if (valid && dirty) save.mutate({ backup: b.diff() as Record<string, unknown> }); }}>
        <Section title={t('system.backup.title')} hint={t('system.backup.hint')}>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={d.enabled} onChange={(e) => b.set('enabled', e.target.checked)} className="accent-[var(--hud-accent)]" />{t('system.backup.enabled')}</label>
          <Field label={t('system.backup.destination')} hint={t('system.backup.destinationHint')}>
            <select className={inputClass} value={d.destination} onChange={(e) => b.set('destination', e.target.value)}>
              <option value="">{t('system.backup.noDestination')}</option>
              {status.destinations.map((s) => <option key={s.ref} value={s.ref}>{s.name} ({s.type})</option>)}
              {d.destination && !status.destinations.some((s) => s.ref === d.destination) && <option value={d.destination}>{t('system.backup.missingDestination')}</option>}
            </select>
          </Field>
          <Field label={t('system.backup.folder')}><input className={`${inputClass} font-mono`} value={d.folder} maxLength={200} autoComplete="off" onChange={(e) => b.set('folder', e.target.value)} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('system.backup.interval')}><NumberInput label={t('system.backup.interval')} value={d.intervalHours} min={1} max={720} onChange={(v) => b.set('intervalHours', v)} /></Field>
            <Field label={t('system.backup.retention')}><NumberInput label={t('system.backup.retention')} value={d.retention} min={1} max={100} onChange={(v) => b.set('retention', v)} /></Field>
          </div>
          <Field label={t('system.backup.passphrase')} hint={t('system.backup.passphraseHint')}>
            <input type="password" autoComplete="new-password" className={inputClass} value={d.passphrase} maxLength={256}
              onFocus={(e) => { if (e.target.value === MASK) b.set('passphrase', ''); }} onChange={(e) => b.set('passphrase', e.target.value)} />
          </Field>
          {weak && <Notice kind="error">{t('system.errors.backup_passphrase_weak')}</Notice>}
          <div className="flex items-center gap-3">
            <Button type="submit" variant="primary" disabled={!valid || !dirty || save.isPending}>{t('common.save')}</Button>
            {save.isError && <Notice kind="error">{errText(t, save.error)}</Notice>}
            {save.isSuccess && !dirty && <Notice kind="ok">{t('system.saved')}</Notice>}
          </div>
        </Section>
      </form>
      <Status status={status} dirty={dirty} />
      <Download />
    </>
  );
}
