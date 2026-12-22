import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass } from '@ologicos/sdk';
import PlexArt from '../components/PlexArt';
import ConfirmDialog from '../components/ConfirmDialog';
import { base, errText, fmtMbps, livePct, mediaLabel, modeClass, post, useAction, useNow, type Session, type Snapshot } from '../usePlex';

const codec = (from: string | null, to: string | null) => (from && to && from !== to ? `${from} → ${to}` : to ?? from ?? '—');

function Card({ s, instanceId, snapshotTs, now, canAct, onStop }: { s: Session; instanceId: string; snapshotTs: string; now: number; canAct: boolean; onStop: (s: Session) => void }) {
  const { t, i18n } = useTranslation('mod:plex');
  const pct = livePct(s, snapshotTs, now);
  const dim = (x: { width?: number | null; height?: number | null }) => (x.width && x.height ? ` ${x.width}×${x.height}` : '');
  return (
    <article className="flex gap-3 rounded-md border border-hud-border bg-hud-surface p-3" data-testid="plex-session">
      <PlexArt instanceId={instanceId} path={s.thumb} alt={s.title ?? s.user} w={160} h={240} className="h-28 w-20 shrink-0" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="truncate text-hud-primary">{mediaLabel(s)}</h3>
            <p className="truncate text-xs text-hud-muted">{[s.subtitle, s.year, s.quality].filter(Boolean).join(' · ')}</p>
          </div>
          <span className={`shrink-0 rounded border px-1.5 py-0.5 text-xs ${modeClass[s.stream.mode]}`} data-testid="plex-mode">{t(`now.mode.${s.stream.mode}`)}</span>
        </div>
        <p className="text-sm">{s.user} <span className="text-xs text-hud-muted">· {t(`now.state.${s.state}`)}</span></p>
        <div role="progressbar" aria-label={t('now.progress', { title: s.title ?? '' })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct ?? 0)} className="h-1.5 overflow-hidden rounded-full bg-hud-border/60">
          <div className={`h-full rounded-full ${s.state === 'playing' ? 'bg-hud-accent' : 'bg-hud-warn'}`} style={{ width: `${pct ?? 0}%` }} />
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-2 text-xs text-hud-muted">
          <dt>{t('now.video')}</dt><dd className="truncate">{t(`now.decision.${s.stream.video.decision}`, { defaultValue: s.stream.video.decision })} · {codec(s.stream.video.from, s.stream.video.to)}{dim(s.stream.video)}</dd>
          <dt>{t('now.audio')}</dt><dd className="truncate">{t(`now.decision.${s.stream.audio.decision}`, { defaultValue: s.stream.audio.decision })} · {codec(s.stream.audio.from, s.stream.audio.to)}</dd>
          <dt>{t('now.device')}</dt>
          <dd className="truncate">{[s.device.product, s.device.platform].filter(Boolean).join(' / ') || '—'} · {s.device.ip ?? '—'} · {s.device.local === null ? '—' : t(s.device.local ? 'now.local' : 'now.remote')}</dd>
        </dl>
        <div className="mt-auto flex items-center justify-between gap-2 text-xs">
          <span className="tabular-nums">{fmtMbps(s.stream.mbps, i18n.language)}{s.stream.speed ? ` · ${t('now.speed', { speed: s.stream.speed })}` : ''}</span>
          {canAct && s.id && <Button variant="danger" onClick={() => onStop(s)}>{t('now.stop')}</Button>}
        </div>
      </div>
    </article>
  );
}

export default function NowPlaying({ instanceId, snapshot, canAct, onSnapshot }: { instanceId: string; snapshot: Snapshot; canAct: boolean; onSnapshot: (s: Snapshot) => void }) {
  const { t } = useTranslation('mod:plex');
  const { run, busy, error } = useAction();
  const [target, setTarget] = useState<Session | null>(null);
  const [reason, setReason] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const live = useMemo(() => snapshot.sessions.some((s) => s.state === 'playing'), [snapshot.sessions]);
  const now = useNow(live);
  const stop = async () => {
    if (!target?.id) return;
    const r = await run(() => post<{ snapshot: Snapshot }>(`${base(instanceId)}/sessions/${encodeURIComponent(target.id as string)}/terminate`, reason.trim() ? { reason: reason.trim() } : {}));
    if (r) { if (r.snapshot) onSnapshot(r.snapshot); setNotice(t('now.stopped')); setTarget(null); setReason(''); }
  };
  return (
    <div className="flex flex-col gap-3">
      {notice && <p role="status" className="text-sm text-hud-ok">{notice}</p>}
      {error && !target && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      {snapshot.sessions.length === 0 ? <p className="text-sm text-hud-muted">{t('now.empty')}</p> : (
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          {snapshot.sessions.map((s) => <Card key={s.id ?? s.key ?? s.user} s={s} instanceId={instanceId} snapshotTs={snapshot.ts} now={now} canAct={canAct} onStop={(x) => { setNotice(null); setTarget(x); }} />)}
        </div>
      )}
      {target && (
        <ConfirmDialog title={t('now.stopTitle', { user: target.user })} warning={t('now.stopWarning', { title: target.title ?? '' })} confirmLabel={t('now.stopConfirm')} busy={busy} onConfirm={() => void stop()} onCancel={() => { setTarget(null); setReason(''); }}>
          <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('now.stopReason')}</span>
            <input className={inputClass} value={reason} maxLength={200} placeholder={t('now.stopPlaceholder')} onChange={(e) => setReason(e.target.value)} />
          </label>
          {error && <p role="alert" className="mt-2 text-sm text-hud-danger">{errText(t, error)}</p>}
        </ConfirmDialog>
      )}
    </div>
  );
}
