import { Fragment, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { apiFetch, ApiError } from '../../auth/session';
import { Button, Modal, inputClass } from '../../components/ui';
import { Markdown } from '../../components/Markdown';
import { useConnection } from '../../sdk/socket';
import { UPDATER_QK, useUpdateProgress, useUpdaterStatus, type HistoryRow, type UpdaterStatus } from '../../store/updater';
import { Field, Notice, Section, errText, useSaveSettings, useSettings, type Settings } from './shared';
import { NumberInput, inRange } from './NumberInput';
import { useDraft } from './useDraft';

const STEPS = ['checking', 'backing_up', 'downloading', 'building', 'switching', 'restarting', 'completed'] as const;
const MASK = '********';

const errKey = (e: unknown) => (e instanceof ApiError ? e.message : 'generic');
const fmtDate = (d: string | null, lng: string) => (d ? new Date(d).toLocaleString(lng) : '—');
const fmtDuration = (ms: number | null) => (ms == null ? '—' : ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);

function StatusCard({ st, onInstall }: { st: UpdaterStatus; onInstall: () => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const check = useMutation({ mutationFn: () => apiFetch<UpdaterStatus>('/api/system/updater/check', { method: 'POST' }), onSuccess: (s) => qc.setQueryData(UPDATER_QK, s) });
  const kind = st.latest?.kind;
  return (
    <Section title={t('system.updates.status')} hint={t('system.updates.statusHint', { repo: st.githubRepo })}>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm md:grid-cols-4">
        <div><dt className="hud-label">{t('system.updates.installed')}</dt><dd className="font-mono text-hud-primary" data-testid="current-version">v{st.currentVersion}</dd></div>
        <div><dt className="hud-label">{t('system.updates.latest')}</dt><dd className="font-mono" data-testid="latest-version">{st.latest ? `v${st.latest.version}` : t('system.updates.upToDate')}</dd></div>
        <div><dt className="hud-label">{t('system.updates.lastCheck')}</dt><dd>{fmtDate(st.checkedAt, i18n.language)}</dd></div>
        <div><dt className="hud-label">{t('system.updates.mode')}</dt><dd>{t(`system.updates.deployment.${st.deploymentMode}`)}</dd></div>
      </dl>
      {kind && <p className={`text-xs ${kind === 'major' ? 'text-hud-warn' : 'text-hud-primary'}`}>{t(`system.updates.kind.${kind}`)}</p>}
      {st.lastError && <Notice kind="error">{t(`system.updates.errors.${st.lastError}`, { defaultValue: t('system.errors.generic') })}</Notice>}
      {st.deploymentMode === 'docker' && st.dockerWebhook === false && <p className="text-xs text-hud-warn">{t('system.updates.dockerManual')}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={check.isPending || !st.enabled} onClick={() => check.mutate()}>{check.isPending ? t('system.updates.checking') : t('system.updates.checkNow')}</Button>
        {st.latest && <Button variant="primary" disabled={!!st.running || (st.deploymentMode === 'docker' && st.dockerWebhook === false)} onClick={onInstall}>{t('system.updates.install', { version: st.latest.version })}</Button>}
        {check.isError && <Notice kind="error">{t(`system.updates.errors.${errKey(check.error)}`, { defaultValue: t('system.errors.generic') })}</Notice>}
      </div>
    </Section>
  );
}

function Changelog({ st }: { st: UpdaterStatus }) {
  const { t } = useTranslation();
  if (!st.latest) return null;
  return (
    <Section title={t('system.updates.changelog', { version: st.latest.version })} hint={st.latest.publishedAt ? new Date(st.latest.publishedAt).toLocaleDateString() : undefined}>
      <div className="max-h-64 overflow-y-auto rounded-md border border-hud-border/60 p-3">{st.latest.body.trim() ? <Markdown>{st.latest.body}</Markdown> : <p className="text-sm text-hud-muted">{t('system.updates.noNotes')}</p>}</div>
      {st.latest.htmlUrl && /^https:\/\//.test(st.latest.htmlUrl) && <a href={st.latest.htmlUrl} target="_blank" rel="noreferrer noopener" className="text-xs text-hud-primary underline">{t('system.updates.openOnGithub')}</a>}
    </Section>
  );
}

function ConfirmModal({ st, onClose, onDone }: { st: UpdaterStatus; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const latest = st.latest!;
  const apply = useMutation({ mutationFn: () => apiFetch('/api/system/updater/apply', { method: 'POST', json: { targetTag: latest.tagName } }), onSuccess: onDone });
  return (
    <Modal wide title={t('system.updates.confirmTitle', { version: latest.version })} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <p className="text-sm">{t('system.updates.confirmBody', { from: st.currentVersion, to: latest.version })}</p>
        {latest.kind === 'major' && <p role="alert" className="text-sm text-hud-warn">{t('system.updates.majorWarning')}</p>}
        <p className="text-xs text-hud-muted">{t(st.deploymentMode === 'docker' ? 'system.updates.confirmDocker' : 'system.updates.confirmRestart')}</p>
        <div className="max-h-56 overflow-y-auto rounded-md border border-hud-border/60 p-3"><Markdown>{latest.body || t('system.updates.noNotes')}</Markdown></div>
        {apply.isError && <Notice kind="error">{t(`system.updates.errors.${errKey(apply.error)}`, { defaultValue: t('system.errors.generic') })}</Notice>}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant={latest.kind === 'major' ? 'danger' : 'primary'} disabled={apply.isPending} onClick={() => apply.mutate()}>{t('system.updates.confirmInstall', { version: latest.version })}</Button>
        </div>
      </div>
    </Modal>
  );
}

function Policy() {
  const { t } = useTranslation();
  const { data } = useSettings();
  const save = useSaveSettings();
  const u = useDraft<Settings['updater']>(data?.settings.updater);
  if (!data || !u.draft) return <p className="text-sm text-hud-muted">{t('common.loading')}</p>;
  const d = u.draft; const w = d.maintenanceWindow;
  const valid = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(d.githubRepo) && inRange(d.checkIntervalHours, 1, 168) && inRange(w.startHour, 0, 23) && inRange(w.endHour, 0, 23);
  const auto = d.updateMode !== 'manual';
  return (
    <form onSubmit={(e) => { e.preventDefault(); const diff = u.diff(); if (valid && Object.keys(diff).length) save.mutate({ updater: diff as Record<string, unknown> }); }}>
      <Section title={t('system.updates.policy')} hint={t('system.updates.policyHint')}>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={d.enabled} onChange={(e) => u.set('enabled', e.target.checked)} className="accent-[var(--hud-accent)]" />{t('system.updates.enabled')}</label>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('system.updates.repo')} hint={t('system.updates.repoHint')}><input className={`${inputClass} font-mono`} value={d.githubRepo} maxLength={140} aria-invalid={!valid} onChange={(e) => u.set('githubRepo', e.target.value.trim())} /></Field>
          <Field label={t('system.updates.token')} hint={t('system.updates.tokenHint')}>
            <input type="password" autoComplete="off" className={`${inputClass} font-mono`} value={d.githubToken} placeholder={t('system.updates.tokenPlaceholder')} onFocus={(e) => { if (e.target.value === MASK) u.set('githubToken', ''); }} onChange={(e) => u.set('githubToken', e.target.value)} />
          </Field>
          <Field label={t('system.updates.channel')}>
            <select className={inputClass} value={d.releaseChannel} onChange={(e) => u.set('releaseChannel', e.target.value as Settings['updater']['releaseChannel'])}>
              {(['stable', 'prerelease'] as const).map((c) => <option key={c} value={c}>{t(`system.updates.channels.${c}`)}</option>)}
            </select>
          </Field>
          <Field label={t('system.updates.interval')}><NumberInput label={t('system.updates.interval')} value={d.checkIntervalHours} min={1} max={168} onChange={(v) => u.set('checkIntervalHours', v)} /></Field>
        </div>
        <Field label={t('system.updates.updateMode')} hint={t('system.updates.updateModeHint')}>
          <select className={inputClass} value={d.updateMode} onChange={(e) => u.set('updateMode', e.target.value as Settings['updater']['updateMode'])}>
            {(['manual', 'auto-patch', 'auto-minor', 'auto-all'] as const).map((m) => <option key={m} value={m}>{t(`system.updates.modes.${m}`)}</option>)}
          </select>
        </Field>
        <fieldset disabled={!auto} className="flex flex-col gap-2 disabled:opacity-50">
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={w.enabled} onChange={(e) => u.set('maintenanceWindow', { ...w, enabled: e.target.checked })} className="accent-[var(--hud-accent)]" />{t('system.updates.window')}</label>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('system.updates.windowStart')}><NumberInput label={t('system.updates.windowStart')} value={w.startHour} min={0} max={23} onChange={(v) => u.set('maintenanceWindow', { ...w, startHour: v })} /></Field>
            <Field label={t('system.updates.windowEnd')}><NumberInput label={t('system.updates.windowEnd')} value={w.endHour} min={0} max={23} onChange={(v) => u.set('maintenanceWindow', { ...w, endHour: v })} /></Field>
          </div>
        </fieldset>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!d.cascadeSatellites} onChange={(e) => u.set('cascadeSatellites', e.target.checked)} className="accent-[var(--hud-accent)]" />{t('system.updates.cascadeSatellites')}</label>
        <p className="-mt-2 text-xs text-hud-muted">{t('system.updates.cascadeSatellitesHint')}</p>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={d.backupBeforeUpdate} onChange={(e) => u.set('backupBeforeUpdate', e.target.checked)} className="accent-[var(--hud-accent)]" />{t('system.updates.backup')}</label>
        <div className="flex items-center justify-end gap-3">
          {save.isError && <Notice kind="error">{errText(t, save.error)}</Notice>}
          {save.isSuccess && <Notice kind="ok">{t('system.saved')}</Notice>}
          <Button type="submit" variant="primary" disabled={!valid || save.isPending}>{t('common.save')}</Button>
        </div>
      </Section>
    </form>
  );
}

function Progress({ st }: { st: UpdaterStatus }) {
  const { t } = useTranslation();
  const { live, lines } = useUpdateProgress();
  const box = useRef<HTMLPreElement>(null);
  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [lines.length]);
  const active = live ?? (st.running ? { step: st.running.step, percent: st.running.percent, status: 'running' as const, message: '' } : null);
  if (!active) return null;
  const idx = STEPS.indexOf(active.step as (typeof STEPS)[number]);
  const bad = active.status === 'failed' || active.status === 'rolled_back';
  return (
    <Section title={t('system.updates.progress')} hint={st.running?.waiting ? t('system.updates.waitingContainer') : undefined}>
      <ol className="flex flex-wrap gap-1.5 text-xs" aria-label={t('system.updates.progress')}>
        {STEPS.map((s, i) => (
          <li key={s} aria-current={s === active.step ? 'step' : undefined} className={`rounded-md border px-2 py-1 ${s === active.step ? (bad ? 'border-hud-danger text-hud-danger' : 'border-hud-accent text-hud-primary') : i < idx || active.status === 'completed' ? 'border-hud-ok/60 text-hud-ok' : 'border-hud-border text-hud-muted'}`}>{t(`system.updates.steps.${s}`)}</li>
        ))}
        {bad && <li className="rounded-md border border-hud-danger px-2 py-1 text-hud-danger">{t(`system.updates.steps.${active.status}`)}</li>}
      </ol>
      <div className="h-1.5 overflow-hidden rounded bg-hud-border/50" role="progressbar" aria-valuenow={active.percent} aria-valuemin={0} aria-valuemax={100}><div className={`h-full transition-all ${bad ? 'bg-hud-danger' : 'bg-hud-accent'}`} style={{ width: `${active.percent}%` }} /></div>
      {lines.length > 0 && <pre ref={box} className="max-h-40 overflow-auto rounded-md border border-hud-border/60 bg-hud-bg/60 p-2 text-xs">{lines.join('\n')}</pre>}
    </Section>
  );
}

function History() {
  const { t, i18n } = useTranslation();
  const { data = [] } = useQuery({ queryKey: ['updater-history'], queryFn: () => apiFetch<HistoryRow[]>('/api/system/updater/history?limit=50') });
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Section title={t('system.updates.history')}>
      {data.length === 0 ? <p className="text-sm text-hud-muted">{t('system.updates.noHistory')}</p> : (
        <table className="w-full text-xs">
          <thead><tr className="hud-label text-left"><th className="py-1 font-normal">{t('system.updates.colDate')}</th><th className="font-normal">{t('system.updates.colVersions')}</th><th className="font-normal">{t('system.updates.colTrigger')}</th><th className="font-normal">{t('system.updates.colDuration')}</th><th className="font-normal">{t('system.updates.colStatus')}</th></tr></thead>
          <tbody>{data.map((h) => (
            <Fragment key={h.id}>
              <tr className="cursor-pointer border-t border-hud-border/60 hover:bg-hud-accent/10" onClick={() => setOpen(open === h.id ? null : h.id)}>
                <td className="py-1">{fmtDate(h.startedAt, i18n.language)}</td><td className="font-mono">v{h.from} → v{h.to}</td><td>{t(`system.updates.triggers.${h.mode}`)}</td><td>{fmtDuration(h.durationMs)}</td>
                <td className={h.status === 'completed' ? 'text-hud-ok' : h.status === 'running' ? 'text-hud-primary' : h.status === 'rolled_back' ? 'text-hud-warn' : 'text-hud-danger'}>{t(`system.updates.status_${h.status}`)}</td>
              </tr>
              {open === h.id && <tr key={`${h.id}-l`}><td colSpan={5}><pre className="max-h-48 overflow-auto rounded-md bg-hud-bg/60 p-2">{h.logs.map((l) => `${new Date(l.at).toLocaleTimeString(i18n.language)}  ${l.line}`).join('\n') || '—'}</pre></td></tr>}
            </Fragment>
          ))}</tbody>
        </table>
      )}
    </Section>
  );
}

export default function UpdatesSection() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { data: st, isError } = useUpdaterStatus();
  const [confirm, setConfirm] = useState(false);
  const connected = useConnection((s) => s.connected);
  const was = useRef(connected);
  // Après le redémarrage du serveur, la reconnexion du socket rafraîchit l'état et l'historique.
  useEffect(() => {
    if (connected && !was.current) { void qc.invalidateQueries({ queryKey: UPDATER_QK }); void qc.invalidateQueries({ queryKey: ['updater-history'] }); }
    was.current = connected;
  }, [connected, qc]);
  if (isError) return <Notice kind="error">{t('system.errors.generic')}</Notice>;
  if (!st) return <p className="text-sm text-hud-muted">{t('common.loading')}</p>;
  return (
    <div>
      <StatusCard st={st} onInstall={() => setConfirm(true)} />
      <Progress st={st} />
      <Changelog st={st} />
      <Policy />
      <History />
      {confirm && st.latest && <ConfirmModal st={st} onClose={() => setConfirm(false)} onDone={() => { useUpdateProgress.getState().clear(); setConfirm(false); void qc.invalidateQueries({ queryKey: UPDATER_QK }); void qc.invalidateQueries({ queryKey: ['updater-history'] }); }} />}
    </div>
  );
}
