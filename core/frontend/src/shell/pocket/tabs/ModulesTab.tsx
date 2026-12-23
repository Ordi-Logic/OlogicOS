import { Suspense, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../../../components/Icon';
import { ErrorBoundary } from '../../../components/ErrorBoundary';
import { StatusDot, inputClass } from '../../../components/ui';
import { useInstances, useModules } from '../../../sdk/data';
import { getModuleUi, hasHelp } from '../../../registry';
import { ModuleHelp } from '../../help/ModuleHelp';
import { tm } from '../../../i18n';
import { lazy } from 'react';
import { POCKET_GROUPS, groupOf, visible, worstStatus, type PocketGroup } from '../model';

const InstancesApp = lazy(() => import('../../../apps/InstancesApp'));
const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Module ouvert en plein écran ; le bouton Retour du téléphone le ferme (entrée d'historique dédiée). */
export function ModuleFullscreen({ moduleId, onClose }: { moduleId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const ui = getModuleUi(moduleId);
  const [config, setConfig] = useState(false);
  const [help, setHelp] = useState(false);
  useEffect(() => {
    window.history.pushState({ pocketModule: moduleId }, '');
    const pop = () => onClose();
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moduleId]);
  const back = () => { if (window.history.state?.pocketModule === moduleId) window.history.back(); else onClose(); };
  const W = ui?.Workspace;
  const name = tm(moduleId, ui?.manifest.name, moduleId);
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="pocket-module-fullscreen">
      <div className="flex shrink-0 items-center gap-2 border-b border-hud-border px-2">
        <button className="inline-flex min-h-12 items-center gap-1 rounded-md px-2 text-sm text-hud-primary" data-testid="pocket-back" onClick={back}>{t('pocket.back')}</button>
        <span className="min-w-0 flex-1 truncate text-center text-sm font-semibold">{name}</span>
        {ui && hasHelp(ui) && (
          <button className="grid h-11 w-11 place-items-center rounded-md text-hud-muted hover:text-hud-primary" aria-pressed={help} aria-label={t('moduleHelp.open')} data-testid="pocket-help" onClick={() => setHelp((v) => !v)}><Icon name="help" size={18} /></button>
        )}
        <button className="grid h-11 w-11 place-items-center rounded-md text-hud-muted hover:text-hud-primary" aria-pressed={config} aria-label={t('pocket.modules.config')} onClick={() => setConfig((v) => !v)}><Icon name="sliders" size={18} /></button>
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
      {ui && help && <ModuleHelp ui={ui} onClose={() => setHelp(false)} className="absolute inset-0" />}
      <div className="pocket-content min-h-0 flex-1 overflow-auto">
        <ErrorBoundary resetKey={`${moduleId}:${config}`} fallback={(err) => <p role="alert" className="p-4 text-sm text-hud-danger">{t('widgets.loadError')} {err.message}</p>}>
          <Suspense fallback={<p className="p-4 text-sm text-hud-muted">{t('common.loading')}</p>}>
            {config ? <InstancesApp initialModuleId={moduleId} /> : W ? <W /> : <p className="p-4 text-sm text-hud-muted">{t('pocket.modules.noWorkspace')}</p>}
          </Suspense>
        </ErrorBoundary>
      </div>
      </div>
    </div>
  );
}

/** Onglet « Modules » : lanceur groupé par famille, avec pastille d'état par module. */
export function ModulesTab() {
  const { t } = useTranslation();
  const { data: modules = [] } = useModules();
  const { data: instances = [] } = useInstances();
  const [open, setOpen] = useState<string | null>(null);
  const [query, setQuery] = useState('');

  const groups = useMemo(() => {
    const q = norm(query);
    const map = new Map<PocketGroup, { id: string; name: string; icon: string; status: ReturnType<typeof worstStatus> }[]>();
    for (const m of visible(modules)) {
      const man = m.manifest!;
      const name = tm(m.id, man.name, m.id);
      if (q && !norm(name).includes(q)) continue;
      const g = groupOf(man.category);
      map.set(g, [...(map.get(g) ?? []), { id: m.id, name, icon: man.icon ?? 'box', status: worstStatus(instances.filter((i) => i.moduleId === m.id)) }]);
    }
    return POCKET_GROUPS.filter((g) => map.has(g)).map((g) => ({ g, items: map.get(g)!.sort((a, b) => a.name.localeCompare(b.name)) }));
  }, [modules, instances, query]);

  if (open) return <ModuleFullscreen moduleId={open} onClose={() => setOpen(null)} />;
  return (
    <div className="flex flex-col gap-4 p-3">
      <input type="search" className={`${inputClass} min-h-11`} placeholder={t('pocket.modules.search')} aria-label={t('pocket.modules.search')} value={query} onChange={(e) => setQuery(e.target.value)} />
      {groups.length === 0 && <p className="text-sm text-hud-muted">{t('pocket.modules.empty')}</p>}
      {groups.map(({ g, items }) => (
        <section key={g} aria-label={t(`pocket.modules.groups.${g}`)}>
          <h2 className="hud-label mb-2">{t(`pocket.modules.groups.${g}`)}</h2>
          <ul className="grid grid-cols-3 gap-2">
            {items.map((m) => (
              <li key={m.id}>
                <button data-testid={`pocket-module-${m.id}`} onClick={() => setOpen(m.id)}
                  className="hud-glass relative flex min-h-24 w-full flex-col items-center justify-center gap-1.5 rounded-lg border border-hud-border px-1 py-2 text-center text-xs active:scale-[0.98]">
                  <span className="absolute right-1.5 top-1.5"><StatusDot status={m.status} label={false} /></span>
                  <Icon name={m.icon} size={26} className="text-hud-primary" />
                  <span className="w-full break-words leading-tight">{m.name}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
