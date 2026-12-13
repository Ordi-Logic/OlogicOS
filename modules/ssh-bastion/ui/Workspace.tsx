// Terminal unifié : répertoire des cibles (gauche), onglets + écran scindé + diffusion (centre), snippets & audit (droite).
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, useAuthRole, useWorkspaceHandoff, type WorkspaceProps } from '@ologicos/sdk';
import TerminalPane, { type PaneHandle, type PaneState } from './TerminalPane';
import Sidebar from './Sidebar';
import RightPanel from './RightPanel';
import QuickConnect from './QuickConnect';
import { MODULE_ID, base, envClass, envOf, parseQuick, type AdhocCreds, type OpenSpec, type OsType, type Target } from './api';

type Layout = '1' | '1x2' | '2x2';
const PANES: Record<Layout, number> = { '1': 1, '1x2': 2, '2x2': 4 };
interface Tab { key: string; title: string; env: ReturnType<typeof envOf>; osType: OsType; spec: OpenSpec; autoLogin: boolean; state: PaneState; latency: number | null }
let seq = 0;

const dot: Record<PaneState, string> = { connecting: 'bg-hud-warn', open: 'bg-hud-ok', closed: 'bg-hud-muted', error: 'bg-hud-danger' };

export default function Workspace(_props: WorkspaceProps) {
  const { t } = useTranslation('mod:ssh-bastion');
  const allowed = useAuthRole(['admin', 'operator']);
  const [targets, setTargets] = useState<Target[]>([]);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [loadErr, setLoadErr] = useState(false);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [layout, setLayout] = useState<Layout>('1');
  const [panel, setPanel] = useState(true);
  const [quick, setQuick] = useState<string | null>(null);
  const [bc, setBc] = useState<{ on: boolean; ask: boolean; keys: string[] }>({ on: false, ask: false, keys: [] });
  const handles = useRef(new Map<string, PaneHandle | null>());

  const load = useCallback(() => {
    setLoadErr(false);
    apiFetch<{ targets: Target[] }>(`${base}/targets`).then((r) => setTargets(r.targets)).catch(() => setLoadErr(true));
    apiFetch<{ favorites: string[] }>(`${base}/prefs`).then((r) => setFavorites(r.favorites)).catch(() => {});
  }, []);
  useEffect(() => { if (allowed) load(); }, [allowed, load]);

  const addTab = useCallback((title: string, env: Tab['env'], osType: OsType, spec: OpenSpec, autoLogin = false) => {
    const key = `t${++seq}`;
    setTabs((c) => [...c, { key, title, env, osType, spec, autoLogin, state: 'connecting', latency: null }]);
    setActive(key);
  }, []);
  const openTarget = useCallback((x: Target) => addTab(x.name, envOf(x), x.osType, { targetId: x.id }, x.osType === 'cisco-aireos' || x.osType === 'cisco-ios'), [addTab]);
  const openAdhoc = (c: AdhocCreds) => { setQuick(null); addTab(`${c.username}@${c.host}`, envOf({ osType: c.osType }), c.osType, { adhoc: c }); };

  const pending = useRef<string | null>(null);
  const apply = useCallback((p: string, list: Target[]) => {
    if (p.startsWith('target:')) { const x = list.find((y) => y.id === p.slice(7)); if (x) openTarget(x); else if (!list.length) pending.current = p; }
    else if (p.startsWith('quick:')) setQuick(p.slice(6));
  }, [openTarget]);
  useWorkspaceHandoff(MODULE_ID, (h) => apply(h.prompt ?? '', targets));
  useEffect(() => { if (pending.current && targets.length) { const p = pending.current; pending.current = null; apply(p, targets); } }, [targets, apply]);

  const closeTab = (key: string) => {
    handles.current.delete(key);
    setTabs((c) => { const n = c.filter((x) => x.key !== key); setActive((a) => (a === key ? (n.at(-1)?.key ?? null) : a)); return n; });
    setBc((b) => ({ ...b, keys: b.keys.filter((k) => k !== key) }));
  };
  const patch = (key: string, p: Partial<Tab>) => setTabs((c) => c.map((x) => (x.key === key ? { ...x, ...p } : x)));

  const route = (from: string, data: string) => {
    const keys = bc.on && bc.keys.includes(from) ? bc.keys : [from];
    for (const k of keys) handles.current.get(k)?.send(data);
  };
  const useSnippet = (cmd: string, run: boolean) => {
    const h = active ? handles.current.get(active) : null;
    if (!h) return;
    if (run) route(active!, `${cmd}\r`); else h.send(cmd); // l'insertion ne vise que l'onglet actif
    h.focus();
  };
  const toggleFav = (id: string) => {
    const next = favorites.includes(id) ? favorites.filter((x) => x !== id) : [...favorites, id];
    setFavorites(next);
    apiFetch(`${base}/prefs`, { method: 'PUT', json: { favorites: next } }).catch(() => setFavorites(favorites));
  };

  if (!allowed) return <p className="p-4 text-sm text-hud-muted" role="alert">{t('forbidden')}</p>;

  const n = PANES[layout];
  let visible = tabs.slice(0, n).map((x) => x.key);
  if (active && !visible.includes(active) && tabs.some((x) => x.key === active)) visible = [...visible.slice(0, n - 1), active];
  const cols = layout === '1' ? 1 : 2; const rows = layout === '2x2' ? 2 : 1;

  return (
    <div className="flex h-full min-h-0 w-full" data-testid="ssh-workspace">
      <div className="w-56 shrink-0">
        <Sidebar targets={targets} favorites={favorites} onOpen={openTarget} onQuick={() => setQuick('')} onToggleFavorite={toggleFav} />
      </div>
      <section className="flex min-w-0 flex-1 flex-col" aria-label={t('terminal.title')}>
        <div className="flex items-center gap-1 border-b border-hud-border px-1" role="tablist" aria-label={t('terminal.tabs')}>
          <div className="flex min-w-0 flex-1 overflow-x-auto">
            {tabs.map((x) => (
              <div key={x.key} role="tab" aria-selected={active === x.key} data-testid="ssh-tab" data-env={x.env}
                className={`flex shrink-0 items-center gap-1.5 border-b-2 px-2 py-1 text-sm ${active === x.key ? `bg-hud-surface ${envClass[x.env]}` : `border-transparent text-hud-muted`}`}>
                {bc.on && <input type="checkbox" aria-label={t('broadcast.include', { name: x.title })} checked={bc.keys.includes(x.key)} onChange={(e) => setBc((b) => ({ ...b, keys: e.target.checked ? [...b.keys, x.key] : b.keys.filter((k) => k !== x.key) }))} />}
                <button type="button" className="flex items-center gap-1.5" onClick={() => setActive(x.key)}>
                  <span className={`h-2 w-2 rounded-full ${dot[x.state]}`} aria-label={t(`state.${x.state}`)} />
                  <span className="max-w-[10rem] truncate">{x.title}</span>
                  {x.env === 'prod' && <span className="rounded border border-hud-danger px-1 text-[10px] text-hud-danger">{t('env.prod')}</span>}
                  {x.latency != null && x.state === 'open' && <span className="text-xs text-hud-muted">{x.latency} ms</span>}
                </button>
                <button type="button" className="text-hud-muted hover:text-hud-danger" aria-label={t('terminal.closeTab', { name: x.title })} onClick={() => closeTab(x.key)}>×</button>
              </div>
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-1 py-1" role="group" aria-label={t('layout.title')}>
            {(['1', '1x2', '2x2'] as const).map((l) => <button key={l} type="button" aria-pressed={layout === l} onClick={() => setLayout(l)} className={`rounded border px-1.5 text-xs ${layout === l ? 'border-hud-accent text-hud-accent' : 'border-hud-border text-hud-muted'}`}>{t(`layout.${l}`)}</button>)}
            <Button aria-pressed={bc.on} disabled={tabs.length < 2 && !bc.on} onClick={() => (bc.on ? setBc({ on: false, ask: false, keys: [] }) : setBc((b) => ({ ...b, ask: true })))} data-testid="ssh-broadcast">{t('broadcast.toggle')}</Button>
            {!panel && <Button onClick={() => setPanel(true)} aria-label={t('right.show')}>‹</Button>}
          </div>
        </div>
        {bc.ask && !bc.on && (
          <div className="flex items-center justify-between gap-2 border-b border-hud-warn bg-hud-surface-strong px-3 py-1.5 text-sm" role="alertdialog" aria-label={t('broadcast.confirmTitle')}>
            <span>{t('broadcast.confirm')}</span>
            <span className="flex gap-1">
              <Button onClick={() => setBc((b) => ({ ...b, ask: false }))}>{t('cancel')}</Button>
              <Button variant="primary" onClick={() => setBc({ on: true, ask: false, keys: active ? [active] : [] })} data-testid="ssh-broadcast-confirm">{t('broadcast.enable')}</Button>
            </span>
          </div>
        )}
        {bc.on && (
          <div className="border-b border-hud-danger bg-hud-danger/20 px-3 py-1 text-sm text-hud-danger" role="alert" data-testid="ssh-broadcast-banner">
            {t('broadcast.banner', { count: bc.keys.length })}
          </div>
        )}
        <div className="relative min-h-0 flex-1">
          {loadErr && <p className="absolute right-2 top-1 z-10 text-xs text-hud-danger" role="alert">{t('loadError')} <button type="button" className="underline" onClick={load}>{t('refresh')}</button></p>}
          {tabs.length === 0 && !quick && <p className="p-6 text-center text-sm text-hud-muted">{t('terminal.empty')}</p>}
          <div className="grid h-full min-h-0 gap-px bg-hud-border" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` }}>
            {tabs.map((x) => (
              <div key={x.key} className={`${visible.includes(x.key) ? '' : 'hidden'} min-h-0 min-w-0 ${active === x.key && n > 1 ? 'ring-1 ring-inset ring-hud-accent' : ''}`} onMouseDown={() => setActive(x.key)}>
                <TerminalPane ref={(h) => { handles.current.set(x.key, h); }} spec={x.spec} autoLogin={x.autoLogin} active={active === x.key}
                  onState={(s) => patch(x.key, { state: s })} onLatency={(ms) => patch(x.key, { latency: ms })} onInput={(d) => route(x.key, d)} />
              </div>
            ))}
          </div>
          {quick !== null && (
            <div className="absolute inset-0 z-20 flex items-start justify-center bg-hud-bg/70 p-6">
              <div className="w-96 max-w-full rounded border border-hud-border bg-hud-surface-strong shadow-hud-glow">
                <QuickConnect initial={parseQuick(quick) ? quick : ''} onConnect={openAdhoc} onCancel={() => setQuick(null)} />
              </div>
            </div>
          )}
        </div>
      </section>
      {panel && <RightPanel onSnippet={useSnippet} canRun={!!active} onClose={() => setPanel(false)} />}
    </div>
  );
}
