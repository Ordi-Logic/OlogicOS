import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass } from '@ologicos/sdk';
import JellyfinArt from '../components/JellyfinArt';
import ConfirmDialog from '../components/ConfirmDialog';
import { base, errText, fmtMbps, livePct, mediaLabel, modeClass, post, useAction, useNow, type Session, type Snapshot } from '../useJellyfin';

const codec = (from: string | null, to: string | null) => (from && to && from !== to ? `${from} → ${to}` : to ?? from ?? '—');

function Card({ s, instanceId, snapshotTs, now, canAct, onStop, onMessage, onPause }: {
  s: Session; instanceId: string; snapshotTs: string; now: number; canAct: boolean; onStop: (s: Session) => void; onMessage: (s: Session) => void; onPause: (s: Session) => void;
}) {
  const { t, i18n } = useTranslation('mod:jellyfin');
  const pct = livePct(s, snapshotTs, now);
  const dim = (x: { width?: number | null; height?: number | null }) => (x.width && x.height ? ` ${x.width}×${x.height}` : '');
  const badge = s.stream.mode === 'transcode-hw' && s.stream.hwType ? `${t('now.mode.transcode-hw')} (${s.stream.hwType})` : t(`now.mode.${s.stream.mode}`);
  return (
    <article className="flex gap-3 rounded-md border border-hud-border bg-hud-surface p-3" data-testid="jellyfin-session">
      <JellyfinArt instanceId={instanceId} itemId={s.artId} alt={s.title ?? s.user} w={160} h={240} className="h-28 w-20 shrink-0" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="truncate text-hud-primary">{mediaLabel(s)}</h3>
            <p className="truncate text-xs text-hud-muted">{[s.subtitle, s.year, s.quality].filter(Boolean).join(' · ')}</p>
          </div>
          <span className={`shrink-0 rounded border px-1.5 py-0.5 text-xs ${modeClass[s.stream.mode]}`} data-testid="jellyfin-mode">{badge}</span>
        </div>
        <p className="text-sm">{s.user} <span className="text-xs text-hud-muted">· {t(`now.state.${s.state}`)}</span></p>
        <div role="progressbar" aria-label={t('now.progress', { title: s.title ?? '' })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct ?? 0)} className="h-1.5 overflow-hidden rounded-full bg-hud-border/60">
          <div className={`h-full rounded-full ${s.state === 'playing' ? 'bg-hud-accent' : 'bg-hud-warn'}`} style={{ width: `${pct ?? 0}%` }} />
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-2 text-xs text-hud-muted">
          <dt>{t('now.video')}</dt><dd className="truncate">{t(`now.decision.${s.stream.video.decision}`, { defaultValue: s.stream.video.decision })} · {codec(s.stream.video.from, s.stream.video.to)}{dim(s.stream.video)}</dd>
          <dt>{t('now.audio')}</dt><dd className="truncate">{t(`now.decision.${s.stream.audio.decision}`, { defaultValue: s.stream.audio.decision })} · {codec(s.stream.audio.from, s.stream.audio.to)}</dd>
          <dt>{t('now.device')}</dt>
          <dd className="truncate">{[s.device.client, s.device.name].filter(Boolean).join(' / ') || '—'} · {s.device.ip ?? '—'} · {s.device.local === null ? '—' : t(s.device.local ? 'now.local' : 'now.remote')}</dd>
        </dl>
        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="tabular-nums">{fmtMbps(s.stream.mbps, i18n.language)}{s.stream.fps ? ` · ${t('now.fps', { fps: Math.round(s.stream.fps) })}` : ''}</span>
          {canAct && s.id && (
            <span className="flex gap-1">
              <Button onClick={() => onPause(s)}>{t(s.state === 'paused' ? 'now.resume' : 'now.pause')}</Button>
              <Button onClick={() => onMessage(s)}>{t('now.message')}</Button>
              <Button variant="danger" onClick={() => onStop(s)}>{t('now.stop')}</Button>
            </span>
          )}
        </div>
      </div>
    </article>
  );
}

export default function NowPlaying({ instanceId, snapshot, canAct, onSnapshot }: { instanceId: string; snapshot: Snapshot; canAct: boolean; onSnapshot: (s: Snapshot) => void }) {
  const { t } = useTranslation('mod:jellyfin');
  const { run, busy, error } = useAction();
  const [stopTarget, setStopTarget] = useState<Session | null>(null);
  const [msgTarget, setMsgTarget] = useState<Session | null>(null);
  const [reason, setReason] = useState('');
  const [header, setHeader] = useState('');
  const [text, setText] = useState('');
  const [seconds, setSeconds] = useState('8');
  const [notice, setNotice] = useState<string | null>(null);
  const live = useMemo(() => snapshot.sessions.some((s) => s.state === 'playing'), [snapshot.sessions]);
  const now = useNow(live);
  const url = (s: Session, action: string) => `${base(instanceId)}/sessions/${encodeURIComponent(s.id as string)}/${action}`;

  const stop = async () => {
    if (!stopTarget?.id) return;
    const r = await run(() => post<{ snapshot: Snapshot }>(url(stopTarget, 'stop'), reason.trim() ? { message: reason.trim() } : {}));
    if (r) { if (r.snapshot) onSnapshot(r.snapshot); setNotice(t('now.stopped')); setStopTarget(null); setReason(''); }
  };
  const pause = async (s: Session) => {
    setNotice(null);
    const r = await run(() => post<{ snapshot: Snapshot }>(url(s, s.state === 'paused' ? 'unpause' : 'pause')));
    if (r?.snapshot) onSnapshot(r.snapshot);
  };
  const send = async () => {
    if (!msgTarget?.id || !text.trim()) return;
    const secs = Math.min(Math.max(Number(seconds) || 8, 1), 60);
    const r = await run(() => post(url(msgTarget, 'message'), { text: text.trim(), ...(header.trim() ? { header: header.trim() } : {}), timeoutMs: secs * 1000 }));
    if (r) { setNotice(t('now.messageSent')); setMsgTarget(null); setText(''); setHeader(''); }
  };
  const closeMsg = () => { setMsgTarget(null); setText(''); setHeader(''); };

  return (
    <div className="flex flex-col gap-3">
      {notice && <p role="status" className="text-sm text-hud-ok">{notice}</p>}
      {error && !stopTarget && !msgTarget && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      {snapshot.sessions.length === 0 ? <p className="text-sm text-hud-muted">{t('now.empty')}</p> : (
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          {snapshot.sessions.map((s) => (
            <Card key={s.id ?? s.user} s={s} instanceId={instanceId} snapshotTs={snapshot.ts} now={now} canAct={canAct}
              onStop={(x) => { setNotice(null); setStopTarget(x); }} onMessage={(x) => { setNotice(null); setMsgTarget(x); }} onPause={(x) => void pause(x)} />
          ))}
        </div>
      )}
      {stopTarget && (
        <ConfirmDialog title={t('now.stopTitle', { user: stopTarget.user })} warning={t('now.stopWarning', { title: stopTarget.title ?? '' })} confirmLabel={t('now.stopConfirm')} busy={busy} onConfirm={() => void stop()} onCancel={() => { setStopTarget(null); setReason(''); }}>
          <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('now.stopReason')}</span>
            <input className={inputClass} value={reason} maxLength={200} placeholder={t('now.stopPlaceholder')} onChange={(e) => setReason(e.target.value)} />
          </label>
          {error && <p role="alert" className="mt-2 text-sm text-hud-danger">{errText(t, error)}</p>}
        </ConfirmDialog>
      )}
      {msgTarget && (
        <ConfirmDialog title={t('now.messageTitle', { user: msgTarget.user })} warning="" confirmLabel={t('now.messageSend')} busy={busy || !text.trim()} onConfirm={() => void send()} onCancel={closeMsg}>
          <div className="flex flex-col gap-2 text-sm">
            <label className="flex flex-col gap-1"><span className="hud-label">{t('now.messageHeader')}</span><input className={inputClass} value={header} maxLength={60} onChange={(e) => setHeader(e.target.value)} /></label>
            <label className="flex flex-col gap-1"><span className="hud-label">{t('now.messageText')}</span><input className={inputClass} value={text} maxLength={200} onChange={(e) => setText(e.target.value)} /></label>
            <label className="flex flex-col gap-1"><span className="hud-label">{t('now.messageTimeout')}</span><input className={inputClass} type="number" min={1} max={60} value={seconds} onChange={(e) => setSeconds(e.target.value)} /></label>
          </div>
          {error && <p role="alert" className="mt-2 text-sm text-hud-danger">{errText(t, error)}</p>}
        </ConfirmDialog>
      )}
    </div>
  );
}
