import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../../components/Icon';
import { CORE_APPS } from '../../apps';
import { getModuleUi } from '../../registry';
import { useInstances, useModules } from '../../sdk/data';
import { tm } from '../../i18n';
import { savePreferences, useAuth } from '../../auth/session';
import { useNotifications } from '../../store/notifications';
import { useWindows } from '../../store/windows';
import { MAX_WIDGETS, useDesktop } from '../../store/desktop';
import { POCKET_GROUPS, groupOf } from '../pocket/model';

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const SYSTEM = '__system';
const FAVORITES = '__favorites';
const favKey = (e: Pick<Entry, 'kind' | 'id'>) => `${e.kind}:${e.id}`;
const NONE: string[] = [];
const SHOW_ALL_KEY = 'ologicos.launcher.showAll';
const readShowAll = () => { try { return localStorage.getItem(SHOW_ALL_KEY) === '1'; } catch { return false; } };
const writeShowAll = (v: boolean) => { try { localStorage.setItem(SHOW_ALL_KEY, v ? '1' : '0'); } catch { /* stockage indisponible : préférence non persistée */ } };

/** Bascule un favori : affichage immédiat, retour arrière si l'enregistrement échoue. */
async function toggleFavorite(key: string, errorMessage: string) {
  const user = useAuth.getState().user;
  if (!user) return;
  const prev = user.launcherFavorites ?? NONE;
  const next = prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key];
  useAuth.getState().setUser({ ...user, launcherFavorites: next });
  try { await savePreferences({ launcherFavorites: next }); } catch {
    const cur = useAuth.getState().user;
    if (cur) useAuth.getState().setUser({ ...cur, launcherFavorites: prev });
    useNotifications.getState().push({
      id: `prefs-${Date.now()}`, ts: new Date().toISOString(), type: 'ui.prefs.error', severity: 'warning',
      moduleId: null, instanceId: null, payload: { message: errorMessage },
    });
  }
}

interface Entry { id: string; kind: 'module' | 'core'; name: string; description: string; icon: string; category: string; categoryLabel: string; instances: number; hasWorkspace: boolean; canPin: boolean }

interface Props { open: boolean; onClose: () => void; triggerRef?: RefObject<HTMLElement | null> }

/** Menu « Applications » : recherche, catégories, ouverture du Workspace, de la configuration, épinglage de widget. */
export function AppLauncherMenu({ open, onClose, triggerRef }: Props) {
  const { t } = useTranslation();
  const { data: modules = [] } = useModules();
  const { data: instances = [], isSuccess: instancesLoaded } = useInstances();
  const isAdmin = useAuth((s) => s.user?.role === 'admin');
  const role = useAuth((s) => s.user?.role);
  const openWindow = useWindows((s) => s.open);
  const favorites = useAuth((s) => s.user?.launcherFavorites ?? NONE);
  const addWidget = useDesktop((s) => s.add);
  const [query, setQuery] = useState('');
  const [cat, setCat] = useState('all');
  const [showAll, setShowAll] = useState(readShowAll);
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
    // Le libellé brut de la catégorie reste cherchable (« supervision », « virtualisation »…).
    const rawLabel = (c?: string) => (c ? t(`launcher.categories.${c}`, { defaultValue: c }) : '');
    const used = new Set(instances.map((i) => i.moduleId));
    // Par défaut, seuls les modules ayant au moins une instance sont listés (tout, tant que les instances ne sont pas chargées).
    const mods = modules.filter((m) => m.status === 'loaded' && m.manifest && !m.hidden && (showAll || !instancesLoaded || used.has(m.id))).map<Entry>((m) => {
      const ui = getModuleUi(m.id);
      const man = m.manifest!;
      const category = groupOf(man.category);
      return {
        id: m.id, kind: 'module', name: tm(m.id, man.name, m.id), description: tm(m.id, man.description, ''), icon: man.icon ?? 'box',
        category, categoryLabel: `${t(`pocket.modules.groups.${category}`)} ${rawLabel(man.category)}`,
        instances: instances.filter((i) => i.moduleId === m.id).length, hasWorkspace: !!ui?.Workspace, canPin: !!ui?.Widget,
      };
    });
    const core = CORE_APPS.filter((a) => a.id !== 'instances' && (!a.adminOnly || isAdmin) && (!a.roles || (!!role && a.roles.includes(role)))).map<Entry>((a) => ({
      id: a.id, kind: 'core', name: t(`apps.${a.id}`), description: t(`launcher.coreApps.${a.id}`, { defaultValue: '' }), icon: a.icon,
      category: SYSTEM, categoryLabel: t('launcher.system'), instances: 0, hasWorkspace: true, canPin: false,
    }));
    return [...mods.sort((a, b) => a.name.localeCompare(b.name)), ...core];
  }, [modules, instances, instancesLoaded, showAll, isAdmin, role, t]);

  const categories = useMemo(() => POCKET_GROUPS.filter((g) => entries.some((e) => e.category === g)), [entries]);
  const q = norm(query.trim());
  const shown = entries.filter((e) => (cat === 'all' || e.category === cat) && (!q || norm(`${e.name} ${e.description} ${e.categoryLabel}`).includes(q)));

  const groupLabel = (id: string) => (id === SYSTEM ? t('launcher.system') : t(`pocket.modules.groups.${id}`));
  // Les favoris sortent de leur catégorie pour s'afficher en tête (onglet « Tous », recherche comprise).
  const isFav = (e: Entry) => favorites.includes(favKey(e));
  const lifted = (e: Entry) => cat === 'all' && isFav(e);
  const sections = [
    { id: FAVORITES, label: t('launcher.favorites'), items: shown.filter(lifted) },
    ...[...categories, SYSTEM].map((id) => ({ id, label: groupLabel(id), items: shown.filter((e) => e.category === id && !lifted(e)) })),
  ].filter((s) => s.items.length > 0);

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

  const toggleShowAll = () => setShowAll((v) => { writeShowAll(!v); return !v; });
  const pill = (id: string, label: string) => (
    <button key={id} role="tab" aria-selected={cat === id} onClick={() => setCat(id)}
      className={`shrink-0 whitespace-nowrap rounded-full border px-3 py-1 text-xs leading-none transition ${cat === id ? 'border-hud-accent bg-hud-accent/20 text-hud-primary' : 'border-hud-border text-hud-muted hover:border-hud-accent/60'}`}>{label}</button>
  );
  const pinTitle = (e: Entry) =>
    pinned[e.id] === 'ok' ? t('launcher.pinned') : pinned[e.id] === 'full' ? t('launcher.pinLimit', { max: MAX_WIDGETS }) : e.instances === 0 ? t('launcher.noInstance') : t('launcher.pin', { name: e.name });

  return (
    <div ref={panel} role="dialog" aria-label={t('shell.launcher')} data-testid="app-launcher"
      className="hud-glass-strong animate-hud-in pointer-events-auto absolute inset-x-0 bottom-full mx-auto mb-3 flex max-h-[min(58rem,calc(100dvh-9rem))] w-[min(76rem,calc(100%-1.5rem))] flex-col gap-3 rounded-xl border border-hud-border p-3 shadow-hud-glow">
      <label className="flex items-center gap-2 rounded-lg border border-hud-border px-2.5 py-1.5 focus-within:border-hud-accent">
        <Icon name="radar" size={15} className="text-hud-muted" />
        <input ref={search} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('launcher.search')} aria-label={t('launcher.search')}
          className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-hud-muted" data-testid="launcher-search" />
      </label>
      <div role="tablist" aria-label={t('launcher.categoriesLabel')} className="flex shrink-0 flex-wrap gap-1.5">
        {pill('all', t('launcher.all'))}
        {categories.map((c) => pill(c, groupLabel(c)))}
        {pill(SYSTEM, t('launcher.system'))}
        <button type="button" onClick={toggleShowAll} aria-pressed={showAll} data-testid="launcher-show-all" title={t('launcher.showAllHint')}
          className={`ml-auto shrink-0 whitespace-nowrap rounded-full border px-3 py-1 text-xs leading-none transition ${showAll ? 'border-hud-accent bg-hud-accent/20 text-hud-primary' : 'border-hud-border text-hud-muted hover:border-hud-accent/60'}`}>{t('launcher.showAll')}</button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
        {shown.length === 0 && <p className="p-4 text-center text-sm text-hud-muted">{t('launcher.empty')}</p>}
        {sections.map((s) => (
      <section key={s.id} aria-labelledby={`launcher-group-${s.id}`} data-testid={`launcher-group-${s.id}`}>
      <h3 id={`launcher-group-${s.id}`} className="hud-label mb-1.5 flex items-center gap-2">
        {s.label}<span className="text-hud-muted">({s.items.length})</span><span aria-hidden className="h-px flex-1 bg-hud-border" />
      </h3>
      <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {s.items.map((e) => (
          <li key={`${e.kind}-${e.id}`} className="group relative">
            <button onClick={() => launch(e)} disabled={!e.hasWorkspace} data-testid={`launcher-card-${e.id}`} title={t('launcher.open', { name: e.name })}
              className="flex h-full w-full items-start gap-2.5 rounded-lg border border-hud-border p-2.5 text-left transition hover:border-hud-accent hover:bg-hud-accent/10 focus-visible:border-hud-accent disabled:cursor-default disabled:opacity-60">
              <Icon name={e.icon} size={22} className="mt-0.5 shrink-0 text-hud-primary" />
              <span className={`min-w-0 flex-1 ${e.kind === 'module' ? 'pr-[5.25rem]' : 'pr-7'}`}>
                <span className="block truncate text-sm font-medium">{e.name}</span>
                {e.description && <span className="line-clamp-2 text-xs text-hud-muted">{e.description}</span>}
                {e.kind === 'module' && <span className="mt-1 block text-[11px] text-hud-accent">{t('launcher.instances', { count: e.instances })}</span>}
              </span>
            </button>
            <span className="absolute right-1.5 top-1.5 flex gap-0.5">
              <button onClick={() => void toggleFavorite(favKey(e), t('prefs.saveError'))} aria-pressed={isFav(e)} data-testid={`launcher-favorite-${e.id}`}
                aria-label={t(isFav(e) ? 'launcher.unfavorite' : 'launcher.favorite', { name: e.name })} title={t(isFav(e) ? 'launcher.unfavorite' : 'launcher.favorite', { name: e.name })}
                className={`order-last grid h-7 w-7 place-items-center rounded-md transition hover:bg-hud-accent/20 hover:text-hud-primary ${isFav(e) ? 'text-hud-warn [&_path]:fill-current' : 'text-hud-muted opacity-0 focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100'}`}>
                <Icon name="star" size={14} />
              </button>
            {e.kind === 'module' && (
              <span className="flex gap-0.5 opacity-0 transition group-focus-within:opacity-100 group-hover:opacity-100">
                <button onClick={() => settings(e)} aria-label={t('launcher.settings', { name: e.name })} title={t('launcher.settings', { name: e.name })} data-testid={`launcher-settings-${e.id}`}
                  className="grid h-7 w-7 place-items-center rounded-md text-hud-muted hover:bg-hud-accent/20 hover:text-hud-primary"><Icon name="sliders" size={14} /></button>
                <button onClick={() => pin(e)} disabled={!e.canPin || e.instances === 0} data-testid={`launcher-pin-${e.id}`} aria-label={pinTitle(e)} title={pinTitle(e)}
                  className="grid h-7 w-7 place-items-center rounded-md text-hud-muted hover:bg-hud-accent/20 hover:text-hud-primary disabled:opacity-40">
                  <Icon name={pinned[e.id] === 'ok' ? 'check' : pinned[e.id] === 'full' ? 'alert' : 'plus'} size={14} />
                </button>
              </span>
            )}
            </span>
          </li>
        ))}
      </ul>
      </section>
        ))}
      </div>
    </div>
  );
}
