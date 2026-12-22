import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, inputClass, sendModuleMessage, useUserEvents } from '@ologicos/sdk';
import { ANSI, MODULE, ctrBase, errText, levelOf, type Ctr, type Level } from '../useDocker';

interface Line { stream: 'stdout' | 'stderr'; ts: string | null; text: string; level: Level }
interface Wire { stream: 'stdout' | 'stderr'; ts: string | null; text: string }
const MAX_LINES = 5000;
type LevelFilter = 'all' | 'warn' | 'error';
const prep = (l: Wire): Line => { const text = l.text.replace(ANSI, ''); return { ...l, text, level: levelOf(text) }; };
const fmtLine = (l: Line) => `${l.ts ? `${l.ts} ` : ''}${l.text}`;

export default function Logs({ instanceId, containers, target, onTarget, autoLive = false }: { instanceId: string; containers: Ctr[]; target: string | null; onTarget: (name: string) => void; autoLive?: boolean }) {
  const { t } = useTranslation('mod:docker-manager');
  const [lines, setLines] = useState<Line[]>([]);
  const [tail, setTail] = useState(200);
  const [q, setQ] = useState('');
  const [level, setLevel] = useState<LevelFilter>('all');
  const [live, setLive] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ended, setEnded] = useState(false);
  const [copied, setCopied] = useState(false);
  const streamId = useRef<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const cid = target;

  // Ouverture via le bouton « Console » d'un conteneur démarré : le suivi en direct démarre immédiatement.
  useEffect(() => { if (autoLive) setLive(true); }, [cid, autoLive]);

  const append = useCallback((add: Line[]) => setLines((cur) => { const n = [...cur, ...add]; return n.length > MAX_LINES ? n.slice(n.length - MAX_LINES) : n; }), []);

  // Historique (hors suivi) : rechargé à chaque changement de conteneur / taille.
  useEffect(() => {
    if (!cid || live) return;
    let off = false; setErr(null); setEnded(false);
    apiFetch<{ lines: Wire[] }>(`${ctrBase(instanceId, cid)}/logs?tail=${tail}&timestamps=true`)
      .then((r) => { if (!off) setLines(r.lines.map(prep)); })
      .catch((e: { message?: string }) => { if (!off) { setLines([]); setErr(e.message ?? 'error'); } });
    return () => { off = true; };
  }, [instanceId, cid, tail, live]);

  // Suivi en direct : abonnement privé (Socket.io) ; l'ancien flux est fermé au changement / à la désactivation / au démontage.
  useEffect(() => {
    if (!cid || !live) return;
    let off = false; streamId.current = null; setLines([]); setErr(null); setEnded(false);
    sendModuleMessage<{ streamId: string; ended?: boolean }>(MODULE, 'docker-manager.logs-subscribe', { instanceId, containerId: cid, tail })
      .then((r) => { if (!off) { streamId.current = r.streamId; if (r.ended) setEnded(true); } })
      .catch((e: { code?: string }) => { if (!off) { setErr(e.code ?? 'error'); setLive(false); } });
    return () => { off = true; streamId.current = null; void sendModuleMessage(MODULE, 'docker-manager.logs-unsubscribe', { instanceId, containerId: cid }).catch(() => {}); };
  }, [instanceId, cid, live, tail]);

  useUserEvents(MODULE, (e) => {
    if (e.type !== 'docker-manager.log-line' || !live) return;
    const p = e.payload as { instanceId?: string; containerId?: string; streamId?: string; lines?: Wire[]; ended?: boolean };
    if (p.instanceId !== instanceId || p.containerId !== cid || (streamId.current && p.streamId !== streamId.current)) return;
    if (p.lines?.length) append(p.lines.map(prep));
    if (p.ended) setEnded(true);
  });

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return lines.filter((l) => (level === 'all' || (level === 'error' ? l.level === 'error' : l.level !== 'info')) && (!s || l.text.toLowerCase().includes(s)));
  }, [lines, q, level]);

  useEffect(() => { const el = box.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [shown]);
  const onScroll = () => { const el = box.current; if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; };

  const text = () => shown.map(fmtLine).join('\n');
  const copy = () => { void navigator.clipboard?.writeText(text()).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {}); };
  const download = () => {
    const url = URL.createObjectURL(new Blob([text()], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = `${(cid ?? 'container').replace(/[^A-Za-z0-9_.-]/g, '_')}.log`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2" data-testid="dm-logs-view">
      <div className="flex flex-wrap items-center gap-2">
        <select className={`${inputClass} max-w-[14rem]`} data-testid="dm-log-target" aria-label={t('logs.container')} value={cid ?? ''} onChange={(e) => onTarget(e.target.value)}>
          <option value="">{t('logs.choose')}</option>
          {containers.map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}
        </select>
        <input className={`${inputClass} max-w-[12rem]`} type="search" data-testid="dm-log-search" aria-label={t('logs.search')} placeholder={t('logs.search')} value={q} onChange={(e) => setQ(e.target.value)} />
        <div role="group" aria-label={t('logs.level')} className="flex gap-1">
          {(['all', 'warn', 'error'] as LevelFilter[]).map((l) => (
            <button key={l} type="button" data-testid={`dm-level-${l}`} aria-pressed={level === l} onClick={() => setLevel(l)}
              className={`rounded border px-2 py-0.5 text-xs ${level === l ? 'border-hud-accent text-hud-primary' : 'border-hud-border text-hud-muted hover:text-hud-text'}`}>{t(`logs.level_${l}`)}</button>))}
        </div>
        <select className={`${inputClass} w-auto`} data-testid="dm-log-tail" aria-label={t('logs.tail')} value={tail} onChange={(e) => setTail(Number(e.target.value))}>
          {[100, 200, 500, 1000].map((n) => <option key={n} value={n}>{t('logs.tailN', { n })}</option>)}
        </select>
        <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" role="switch" data-testid="dm-live" checked={live} disabled={!cid} onChange={(e) => setLive(e.target.checked)} />{t('logs.live')}</label>
        <span className="ml-auto flex gap-1">
          <Button className="px-2 py-0.5 text-xs" data-testid="dm-log-copy" disabled={!shown.length} onClick={copy}>{copied ? t('logs.copied') : t('logs.copy')}</Button>
          <Button className="px-2 py-0.5 text-xs" data-testid="dm-log-download" disabled={!shown.length} onClick={download}>{t('logs.download')}</Button>
        </span>
      </div>
      {err && <p role="alert" className="text-sm text-hud-danger">{errText(t, err)}</p>}
      {ended && <p role="status" className="text-xs text-hud-warn" data-testid="dm-log-ended">{t('logs.ended')}</p>}
      <div ref={box} onScroll={onScroll} role="log" aria-live="off" aria-label={t('logs.console')} tabIndex={0} data-testid="dm-console"
        className="min-h-[14rem] flex-1 overflow-auto rounded border border-hud-border bg-hud-bg p-2 font-mono text-xs leading-relaxed">
        {!cid ? <p className="text-hud-muted">{t('logs.choose')}</p> : !shown.length ? <p className="text-hud-muted">{t('logs.empty')}</p> : shown.map((l, i) => (
          <div key={i} data-level={l.level} className={`whitespace-pre-wrap break-all ${l.level === 'error' ? 'text-hud-danger' : l.level === 'warn' ? 'text-hud-warn' : 'text-hud-text'}`}>
            {l.ts && <span className="mr-2 text-hud-muted">{l.ts}</span>}{l.text}
          </div>))}
      </div>
    </div>
  );
}
