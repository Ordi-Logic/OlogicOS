import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../../components/Icon';
import { coreApp } from '../../apps';
import { getModuleUi } from '../../registry';
import { useInstances } from '../../sdk/data';
import { tm } from '../../i18n';
import { topWindowId, useWindows, type WinState } from '../../store/windows';
import { useDesktop } from '../../store/desktop';

export interface WindowGroup { key: string; appId: string; moduleId?: string; windows: WinState[] }

/** Une entrée par module (ou par application du cœur) ayant au moins une fenêtre ouverte ou réduite. */
export function groupWindows(windows: WinState[]): WindowGroup[] {
  const map = new Map<string, WindowGroup>();
  for (const w of windows) {
    const key = w.moduleId ?? w.appId;
    const g = map.get(key);
    if (g) g.windows.push(w);
    else map.set(key, { key, appId: w.appId, moduleId: w.moduleId, windows: [w] });
  }
  return [...map.values()];
}

export function TaskbarItem({ group }: { group: WindowGroup }) {
  const { t } = useTranslation();
  const { data: instances = [] } = useInstances();
  const { toggleMinimize, restore, focus } = useWindows();
  const activeDesktop = useDesktop((s) => s.activeId);
  const top = useWindows((s) => topWindowId(s.windows, activeDesktop));
  const [list, setList] = useState<{ left: number; bottom: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);

  const ui = group.moduleId ? getModuleUi(group.moduleId) : undefined;
  const core = group.moduleId ? undefined : coreApp(group.appId);
  const label = group.moduleId ? tm(group.moduleId, ui?.manifest.name, group.moduleId) : t(`apps.${group.appId}`);
  const icon = group.moduleId ? ui?.manifest.icon ?? 'box' : core?.icon ?? 'box';
  const testId = group.moduleId ? `dock-ws-${group.moduleId}` : `dock-${group.appId}`;

  const count = group.windows.length;
  const active = group.windows.some((w) => w.id === top);
  const allMinimized = group.windows.every((w) => w.minimized);
  const winLabel = (w: WinState) => {
    const kind = w.windowType === 'settings' ? t('windows.settings') : w.windowType === 'workspace' ? t('windows.workspace') : '';
    const inst = w.instanceId ? instances.find((i) => i.id === w.instanceId)?.name : undefined;
    return [kind, inst].filter(Boolean).join(' · ') || label;
  };

  useEffect(() => { if (count < 2) setList(null); }, [count]);
  useEffect(() => {
    if (!list) return;
    const down = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest?.('[data-taskbar-list],[data-taskbar-btn]')) setList(null); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setList(null); };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); };
  }, [list]);

  function onClick() {
    if (count === 1) return toggleMinimize(group.windows[0]!.id);
    if (list) return setList(null);
    const r = btn.current!.getBoundingClientRect();
    setList({ left: r.left + r.width / 2, bottom: window.innerHeight - r.top + 10 });
  }
  function pick(w: WinState) {
    if (w.minimized) restore(w.id); else focus(w.id);
    setList(null);
  }

  const tooltip = count === 1 ? [label, winLabel(group.windows[0]!)].filter((v, i, a) => a.indexOf(v) === i).join(' — ') : t('shell.windowsOf', { count, name: label });

  return (
    <li className="shrink-0">
      <button
        ref={btn} onClick={onClick} aria-label={tooltip} title={tooltip} data-testid={testId} data-taskbar-btn
        data-state={active ? 'active' : allMinimized ? 'minimized' : 'open'} aria-expanded={count > 1 ? !!list : undefined}
        className={`relative grid h-11 w-11 place-items-center rounded-xl border transition hover:-translate-y-1 hover:border-hud-accent hover:bg-hud-accent/15
          ${active ? 'border-hud-accent bg-hud-accent/20 shadow-hud-glow' : 'border-hud-accent/40 bg-hud-accent/5'} ${allMinimized ? 'opacity-60' : ''}`}
      >
        <Icon name={icon} size={22} className="text-hud-primary" />
        {count > 1 && (
          <span data-testid={`${testId}-count`} className="absolute -right-1 -top-1 grid h-4 min-w-4 place-items-center rounded-full bg-hud-accent px-1 text-[10px] font-bold text-hud-accent-contrast">{count}</span>
        )}
        <span aria-hidden="true" className={`absolute -bottom-1 h-1 rounded-full bg-hud-accent ${allMinimized ? 'w-1' : active ? 'w-5 shadow-hud-glow' : 'w-3'}`} />
      </button>
      {list && (
        <ul data-taskbar-list role="menu" aria-label={label} style={{ left: list.left, bottom: list.bottom }}
          className="hud-glass-strong animate-hud-in fixed z-[8000] min-w-44 -translate-x-1/2 rounded-lg border border-hud-border p-1 shadow-hud-glow">
          {group.windows.map((w) => (
            <li key={w.id} role="none">
              <button role="menuitem" onClick={() => pick(w)} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-hud-accent/15">
                <Icon name={icon} size={14} className="text-hud-primary" />
                <span className="flex-1 truncate">{winLabel(w)}</span>
                {w.minimized && <span className="text-[10px] uppercase text-hud-muted">{t('windows.minimizedTag')}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}
