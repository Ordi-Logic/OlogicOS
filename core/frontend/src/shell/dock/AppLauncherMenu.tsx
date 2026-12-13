import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../../components/Icon';
import { CORE_APPS } from '../../apps';
import { getModuleUi } from '../../registry';
import { useInstances, useModules } from '../../sdk/data';
import { tm } from '../../i18n';
import { useAuth } from '../../auth/session';
import { useWindows } from '../../store/windows';
import { MAX_WIDGETS, useDesktop } from '../../store/desktop';

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const SYSTEM = '__system';

interface Entry { id: string; kind: 'module' | 'core'; name: string; description: string; icon: string; category: string; categoryLabel: string; instances: number; hasWorkspace: boolean; canPin: boolean }

interface Props { open: boolean; onClose: () => void; triggerRef?: RefObject<HTMLElement | null> }

/** Menu « Applications » : recherche, catégories, ouverture du Workspace, de la configuration, épinglage de widget. */
export function AppLauncherMenu({ open, onClose, triggerRef }: Props) {
  const { t } = useTranslation();
  const { data: modules = [] } = useModules();
  const { data: instances = [] } = useInstances();
  const isAdmin = useAuth((s) => s.user?.role === 'admin');
  const openWindow = useWindows((s) => s.open);
  const addWidget = useDesktop((s) => s.add);
  const [query, setQuery] = useState('');
  const [cat, setCat] = useState('all');
  const [pinned, setPinned] = useState<Record<string, 'ok' | 'full'>>({});
  const panel = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery(''); setCat('all'); setPinned({});
    search.current?.focus();
    const down = (e: MouseEvent) => {
      const n = e.target as Node;
      if (!panel.current?.contains(n) && !triggerRef?.current?.contains(n)) onClose();
    };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { onClose(); triggerRef?.current?.focus(); } };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); };
  }, [open, onClose, triggerRef]);

  const entries = useMemo<Entry[]>(() => {
    const catLabel = (c: string) => t(`launcher.categories.${c}`, { defaultValue: c });
    const mods = modules.filter((m) => m.status === 'loaded' && m.manifest).map<Entry>((m) => {
      const ui = getModuleUi(m.id);
      const man = m.manifest!;
      const category = man.category ?? 'other';
      return {
        id: m.id, kind: 'module', name: tm(m.id, man.name, m.id), description: tm(m.id, man.description, ''), icon: man.icon ?? 'box',
        category, categoryLabel: catLabel(category),
        instances: instances.filter((i) => i.moduleId === m.id).length, hasWorkspace: !!ui?.Workspace, canPin: !!ui?.Widget,
      };
    });
    const core = CORE_APPS.filter((a) => a.id !== 'instances' && (!a.adminOnly || isAdmin)).map<Entry>((a) => ({
      id: a.id, kind: 'core', name: t(`apps.${a.id}`), description: t(`launcher.coreApps.${a.id}`, { defaultValue: '' }), icon: a.icon,
      category: SYSTEM, categoryLabel: t('launcher.system'), instances: 0, hasWorkspace: true, canPin: false,
    }));
    return [...mods.sort((a, b) => a.name.localeCompare(b.name)), ...core];
  }, [modules, instances, isAdmin, t]);

  const categories = useMemo(() => [...new Set(entries.filter((e) => e.kind === 'module').map((e) => e.category))].sort(), [entries]);
  const q = norm(query.trim());
  const shown = entries.filter((e) => (cat === 'all' || e.category === cat) && (!q || norm(`${e.name} ${e.description} ${e.categoryLabel}`).includes(q)));

  if (!open) return null;

  const launch = (e: Entry) => {
    if (e.kind === 'core') { const a = CORE_APPS.find((x) => x.id === e.id)!; openWindow({ appId: e.id, w: a.w, h: a.h }); }
    else openWindow({ appId: 'workspace', moduleId: e.id });
    onClose();
  };
  const settings = (e: Entry) => { openWindow({ appId: 'settings', moduleId: e.id, w: 900, h: 540 }); onClose(); };
  const pin = (e: Entry) => {
    const first = instances.find((i) => i.moduleId === e.id);
    const id = addWidget({ moduleId: e.id, mode: 'single', instanceId: first?.id, displayMode: getModuleUi(e.id)?.manifest.ui?.widget?.defaultMultiInstanceMode });
    setPinned((p) => ({ ...p, [e.id]: id ? 'ok' : 'full' }));
  };

  const pill = (id: string, label: string) => (
    <button key={id} role="tab" aria-selected={cat === id} onClick={() => setCat(id)}
      className={`shrink-0 whitespace-nowrap rounded-full border px-3 py-1 text-xs leading-none transition ${cat === id ? 'border-hud-accent bg-hud-accent/20 text-hud-primary' : 'border-hud-border text-hud-muted hover:border-hud-accent/60'}`}>{label}</button>
  );
  const pinTitle = (e: Entry) =>
    pinned[e.id] === 'ok' ? t('launcher.pinned') : pinned[e.id] === 'full' ? t('launcher.pinLimit', { max: MAX_WIDGETS }) : e.instances === 0 ? t('launcher.noInstance') : t('launcher.pin', { name: e.name });

  return (
    <div ref={panel} role="dialog" aria-label={t('shell.launcher')} data-testid="app-launcher"
      className="hud-glass-strong animate-hud-in absolute bottom-full left-0 mb-3 flex max-h-[min(44rem,80vh)] w-[min(52rem,calc(100vw-1.5rem))] flex-col gap-2 rounded-xl border border-hud-border p-3 shadow-hud-glow">
      <label className="flex items-center gap-2 rounded-lg border border-hud-border px-2.5 py-1.5 focus-within:border-hud-accent">
        <Icon name="radar" size={15} className="text-hud-muted" />
        <input ref={search} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('launcher.search')} aria-label={t('launcher.search')}
          className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-hud-muted" data-testid="launcher-search" />
      </label>
      <div role="tablist" aria-label={t('launcher.categoriesLabel')} className="flex shrink-0 flex-wrap gap-1.5">
        {pill('all', t('launcher.all'))}
        {categories.map((c) => pill(c, t(`launcher.categories.${c}`, { defaultValue: c })))}
        {pill(SYSTEM, t('launcher.system'))}
      </div>
      <ul className="grid min-h-0 flex-1 grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
        {shown.length === 0 && <li className="col-span-full p-4 text-center text-sm text-hud-muted">{t('launcher.empty')}</li>}
        {shown.map((e) => (
          <li key={`${e.kind}-${e.id}`} className="group relative">
            <button onClick={() => launch(e)} disabled={!e.hasWorkspace} data-testid={`launcher-card-${e.id}`} title={t('launcher.open', { name: e.name })}
              className="flex h-full w-full items-start gap-2.5 rounded-lg border border-hud-border p-2.5 text-left transition hover:border-hud-accent hover:bg-hud-accent/10 focus-visible:border-hud-accent disabled:cursor-default disabled:opacity-60">
              <Icon name={e.icon} size={22} className="mt-0.5 shrink-0 text-hud-primary" />
              <span className="min-w-0 flex-1 pr-12">
                <span className="block truncate text-sm font-medium">{e.name}</span>
                {e.description && <span className="line-clamp-2 text-xs text-hud-muted">{e.description}</span>}
                {e.kind === 'module' && <span className="mt-1 block text-[11px] text-hud-accent">{t('launcher.instances', { count: e.instances })}</span>}
              </span>
            </button>
            {e.kind === 'module' && (
              <span className="absolute right-1.5 top-1.5 flex gap-0.5 opacity-0 transition group-focus-within:opacity-100 group-hover:opacity-100">
                <button onClick={() => settings(e)} aria-label={t('launcher.settings', { name: e.name })} title={t('launcher.settings', { name: e.name })} data-testid={`launcher-settings-${e.id}`}
                  className="grid h-7 w-7 place-items-center rounded-md text-hud-muted hover:bg-hud-accent/20 hover:text-hud-primary"><Icon name="sliders" size={14} /></button>
                <button onClick={() => pin(e)} disabled={!e.canPin || e.instances === 0} data-testid={`launcher-pin-${e.id}`} aria-label={pinTitle(e)} title={pinTitle(e)}
                  className="grid h-7 w-7 place-items-center rounded-md text-hud-muted hover:bg-hud-accent/20 hover:text-hud-primary disabled:opacity-40">
                  <Icon name={pinned[e.id] === 'ok' ? 'check' : pinned[e.id] === 'full' ? 'alert' : 'plus'} size={14} />
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
