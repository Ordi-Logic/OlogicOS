// Un terminal xterm lié à UNE session SSH serveur. Le flux brut arrive par `user-event` (salle privée), la saisie repart par `module-message`.
import { useEffect, useImperativeHandle, useRef, useState, forwardRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { SearchAddon } from '@xterm/addon-search';
import '@xterm/xterm/css/xterm.css';
import { sendModuleMessage, useUserEvents, Button, inputClass } from '@ologicos/sdk';
import { MODULE_ID, b64ToBytes, type OpenSpec } from './api';

export type PaneState = 'connecting' | 'open' | 'closed' | 'error';
export interface PaneHandle { send: (data: string) => void; focus: () => void }
interface Props {
  spec: OpenSpec; autoLogin?: boolean; active: boolean;
  onState: (s: PaneState, info?: { sessionId?: string; error?: string; osType?: string }) => void;
  onLatency: (ms: number) => void;
  onInput: (data: string) => void;
}

/** Couleurs du thème lues à l'exécution dans les variables CSS `--hud-*` (aucune valeur en dur ; suit `data-theme`). */
function hudTheme() {
  const cs = getComputedStyle(document.documentElement);
  const v = (n: string, d: string) => cs.getPropertyValue(n).trim() || d;
  return { background: v('--hud-bg', 'black'), foreground: v('--hud-text', 'white'), cursor: v('--hud-accent', 'white'), selectionBackground: v('--hud-border', 'gray') };
}

const TerminalPane = forwardRef<PaneHandle, Props>(function TerminalPane({ spec, autoLogin, active, onState, onLatency, onInput }, ref) {
  const { t } = useTranslation('mod:ssh-bastion');
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const search = useRef<SearchAddon | null>(null);
  const sid = useRef<string | null>(null);
  const cb = useRef({ onState, onLatency, onInput });
  cb.current = { onState, onLatency, onInput };
  const specRef = useRef<OpenSpec | null>(spec); // les identifiants ad hoc sont effacés après l'ouverture
  const [findOpen, setFindOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [closed, setClosed] = useState<string | null>(null);

  const send = (data: string) => {
    if (!sid.current) return;
    const t0 = performance.now();
    sendModuleMessage(MODULE_ID, 'ssh-bastion.input', { sessionId: sid.current, data }).then(() => cb.current.onLatency(Math.round(performance.now() - t0)), () => {});
  };
  useImperativeHandle(ref, () => ({ send, focus: () => term.current?.focus() }));

  useUserEvents(MODULE_ID, (e) => {
    const p = e.payload as { sessionId?: string; data?: string; reason?: string };
    if (!sid.current || p.sessionId !== sid.current) return;
    if (e.type === 'ssh-bastion.pty-data' && p.data) term.current?.write(b64ToBytes(p.data));
    if (e.type === 'ssh-bastion.pty-closed') { sid.current = null; setClosed(p.reason ?? 'closed'); cb.current.onState('closed'); }
  });

  useEffect(() => {
    if (!host.current) return;
    const tm = new Terminal({ cursorBlink: true, fontFamily: 'monospace', fontSize: 13, scrollback: 5000, theme: hudTheme(), allowProposedApi: true });
    const fit = new FitAddon(); const sa = new SearchAddon();
    tm.loadAddon(fit); tm.loadAddon(new WebLinksAddon()); tm.loadAddon(sa);
    tm.open(host.current);
    term.current = tm; search.current = sa;
    tm.attachCustomKeyEventHandler((ev) => {
      if (ev.type === 'keydown' && ev.ctrlKey && !ev.shiftKey && ev.key.toLowerCase() === 'f') { setFindOpen(true); return false; }
      return true;
    });
    const dataSub = tm.onData((d) => cb.current.onInput(d));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const doFit = () => {
      try { fit.fit(); } catch { return; }
      clearTimeout(timer);
      timer = setTimeout(() => { if (sid.current) sendModuleMessage(MODULE_ID, 'ssh-bastion.resize', { sessionId: sid.current, cols: tm.cols, rows: tm.rows }).catch(() => {}); }, 100);
    };
    const ro = new ResizeObserver(doFit); ro.observe(host.current);
    const mo = new MutationObserver(() => { tm.options.theme = hudTheme(); });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    try { fit.fit(); } catch { /* conteneur invisible */ }

    let dead = false;
    const s = specRef.current;
    // Ouverture différée d'un tick : le double montage de React (StrictMode) annule le premier avant qu'une session ne soit ouverte (pas d'entrée d'audit parasite).
    const opener = s ? setTimeout(() => {
      cb.current.onState('connecting');
      sendModuleMessage<{ sessionId: string; osType: string }>(MODULE_ID, 'ssh-bastion.open', { ...s, cols: tm.cols, rows: tm.rows, autoLogin: autoLogin === true })
        .then((r) => {
          if (dead) { sendModuleMessage(MODULE_ID, 'ssh-bastion.close', { sessionId: r.sessionId }).catch(() => {}); return; }
          sid.current = r.sessionId; if (s?.adhoc) specRef.current = null; // identifiants ad hoc oubliés côté navigateur
          cb.current.onState('open', { sessionId: r.sessionId, osType: r.osType }); tm.focus();
        })
        .catch((e: { code?: string }) => { if (!dead) { setClosed(e.code ?? 'error'); cb.current.onState('error', { error: e.code ?? 'error' }); } });
    }, 0) : undefined;
    return () => {
      dead = true; clearTimeout(opener); clearTimeout(timer); ro.disconnect(); mo.disconnect(); dataSub.dispose();
      if (sid.current) sendModuleMessage(MODULE_ID, 'ssh-bastion.close', { sessionId: sid.current }).catch(() => {});
      sid.current = null; tm.dispose(); term.current = null;
    };
  }, [attempt]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (active) term.current?.focus(); }, [active]);

  const find = (back = false) => { if (!query) return; if (back) search.current?.findPrevious(query); else search.current?.findNext(query); };
  const canRetry = !!specRef.current;

  return (
    <div className="relative h-full min-h-0 w-full bg-hud-bg" data-testid="ssh-pane">
      {/* Le padding reste hors du conteneur de xterm : FitAddon compterait sinon ces pixels comme des lignes (dernière ligne coupée). */}
      <div className="h-full w-full p-1">
        <div ref={host} className="h-full w-full overflow-hidden" />
      </div>
      {findOpen && (
        <div className="absolute right-3 top-2 flex items-center gap-1 rounded border border-hud-border bg-hud-surface-strong p-1" role="search">
          <input autoFocus className={`${inputClass} w-44`} aria-label={t('terminal.search')} placeholder={t('terminal.search')} value={query}
            onChange={(e) => { setQuery(e.target.value); if (e.target.value) search.current?.findNext(e.target.value); }}
            onKeyDown={(e) => { if (e.key === 'Enter') find(e.shiftKey); if (e.key === 'Escape') { setFindOpen(false); term.current?.focus(); } }} />
          <Button onClick={() => find(true)} aria-label={t('terminal.prev')}>↑</Button>
          <Button onClick={() => find()} aria-label={t('terminal.next')}>↓</Button>
          <Button onClick={() => { setFindOpen(false); term.current?.focus(); }} aria-label={t('terminal.closeSearch')}>×</Button>
        </div>
      )}
      {closed && (
        <div className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 border-t border-hud-border bg-hud-surface-strong px-3 py-1.5 text-xs" role="status" data-testid="ssh-closed">
          <span className="text-hud-warn">{t(`closeReason.${closed}`, { defaultValue: t(`errors.${closed}`, { defaultValue: closed }) })}</span>
          {canRetry && <Button onClick={() => { setClosed(null); setAttempt((n) => n + 1); }}>{t('terminal.reconnect')}</Button>}
        </div>
      )}
    </div>
  );
});
export default TerminalPane;
