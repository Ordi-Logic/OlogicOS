import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CORE_APPS } from '../../apps';
import { lockSession, useAuth } from '../../auth/session';
import { Icon } from '../../components/Icon';
import { tm } from '../../i18n';
import { getModuleUi } from '../../registry';
import { useInstances, useModules } from '../../sdk/data';
import { useOpenInstanceCreator } from '../../sdk/instanceCreator';
import { useOpenWorkspace } from '../../sdk/workspace';
import { useWindows } from '../../store/windows';
import { canSeeApp, searchEntries, type SearchEntry } from './entries';
import { useSearchPalette } from './store';

/** Recherche globale (Ctrl+K) : instances, modules, applications et quelques actions. */
export function CommandPalette() {
  const open = useSearchPalette((s) => s.open);
  const locked = useAuth((s) => !!s.lock);
  return open && !locked ? <Palette /> : null;
}

function Palette() {
  const { t } = useTranslation();
  const setOpen = useSearchPalette((s) => s.setOpen);
  const role = useAuth((s) => s.user?.role);
  const { data: modules = [] } = useModules();
  const { data: instances = [] } = useInstances();
  const openWindow = useWindows((s) => s.open);
  const openWorkspace = useOpenWorkspace();
  const openCreator = useOpenInstanceCreator();
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    input.current?.focus();
    // Le focus ne revient que s'il n'a pas été pris par la fenêtre qu'on vient d'ouvrir.
    return () => { if (document.activeElement === document.body) before?.focus(); };
  }, []);

  const entries = useMemo<SearchEntry[]>(() => {
    const usable = modules.filter((m) => m.status === 'loaded' && m.manifest && !m.hidden);
    const named = usable.map((m) => {
      const ui = getModuleUi(m.id);
      const name = tm(m.id, m.manifest!.name, m.id);
      const openModule = (instanceId?: string) => (ui?.Workspace ? openWorkspace(m.id, { instanceId }) : openWindow({ appId: 'settings', moduleId: m.id, w: 900, h: 540 }));
      return { m, name, icon: m.manifest!.icon ?? 'box', openModule };
    }).sort((a, b) => a.name.localeCompare(b.name));
    const byId = new Map(named.map((x) => [x.m.id, x]));

    const found: SearchEntry[] = [...instances].sort((a, b) => a.name.localeCompare(b.name)).flatMap((i) => {
      const mod = byId.get(i.moduleId);
      if (!mod) return [];
      return [{ id: `i:${i.id}`, kind: 'instance', label: i.name, detail: mod.name, icon: mod.icon, keywords: i.moduleId, run: () => mod.openModule(i.id) }];
    });
    for (const x of named) {
      found.push({ id: `m:${x.m.id}`, kind: 'module', label: x.name, detail: tm(x.m.id, x.m.manifest!.description, ''), icon: x.icon, keywords: `${x.m.id} ${x.m.manifest!.category ?? ''}`, run: () => x.openModule() });
    }
    for (const a of CORE_APPS.filter((app) => canSeeApp(app, role))) {
      found.push({ id: `a:${a.id}`, kind: 'app', label: t(`apps.${a.id}`), detail: t(`launcher.coreApps.${a.id}`, { defaultValue: '' }), icon: a.icon, keywords: a.id, run: () => openWindow({ appId: a.id, w: a.w, h: a.h }) });
    }
    found.push({ id: 'x:lock', kind: 'action', label: t('lock.now'), detail: '', icon: 'lock', keywords: '', run: () => void lockSession('screen').catch((err) => console.warn('[lock] verrouillage impossible', err)) });
    if (role === 'admin') {
      for (const x of named) {
        if (x.m.manifest!.singleton && instances.some((i) => i.moduleId === x.m.id)) continue;
        found.push({ id: `n:${x.m.id}`, kind: 'action', label: t('search.addInstance', { name: x.name }), detail: '', icon: 'plus', keywords: x.m.id, run: () => openCreator(x.m.id) });
      }
    }
    return found;
  }, [modules, instances, role, t, openWindow, openWorkspace, openCreator]);

  const shown = searchEntries(entries, query);
  const active = Math.min(index, shown.length - 1);
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' }); }, [active]);

  const launch = (e: SearchEntry) => { setOpen(false); e.run(); };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); setOpen(false); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (shown.length) setIndex((active + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length);
    } else if (e.key === 'Enter' && shown[active]) { e.preventDefault(); launch(shown[active]); }
    else if (e.key === 'Tab') e.preventDefault(); // le focus reste dans la saisie
  };

  return (
    <div className="fixed inset-0 z-[8000] flex items-start justify-center px-3 pt-[12vh]" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
      <div role="dialog" aria-modal="true" aria-label={t('search.title')} data-testid="command-palette"
        className="hud-glass-strong animate-hud-in flex max-h-[70vh] w-full max-w-xl flex-col gap-2 rounded-xl border border-hud-border p-3 shadow-hud-glow">
        <label className="flex items-center gap-2 rounded-lg border border-hud-border px-2.5 py-1.5 focus-within:border-hud-accent">
          <Icon name="search" size={16} className="text-hud-muted" />
          <input ref={input} value={query} onChange={(e) => { setQuery(e.target.value); setIndex(0); }} onKeyDown={onKeyDown}
            role="combobox" aria-expanded="true" aria-controls="command-palette-results" aria-activedescendant={shown[active] ? `cp-${shown[active].id}` : undefined}
            aria-label={t('search.title')} placeholder={t('search.placeholder')} data-testid="command-palette-input"
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-hud-muted" />
        </label>
        {shown.length === 0 && <p className="px-2 py-3 text-sm text-hud-muted" role="status">{t('search.empty')}</p>}
        <ul ref={list} id="command-palette-results" role="listbox" aria-label={t('search.title')} className="min-h-0 overflow-auto">
          {shown.map((e, i) => (
            <li key={e.id} id={`cp-${e.id}`} role="option" aria-selected={i === active} onMouseMove={() => setIndex(i)} onClick={() => launch(e)}
              className={`flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm ${i === active ? 'bg-hud-accent/20 text-hud-primary' : ''}`}>
              <Icon name={e.icon} size={15} className="shrink-0 text-hud-primary" />
              <span className="shrink-0 truncate">{e.label}</span>
              <span className="min-w-0 flex-1 truncate text-xs text-hud-muted">{e.detail}</span>
              <span className="hud-label shrink-0">{t(`search.kind.${e.kind}`)}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
