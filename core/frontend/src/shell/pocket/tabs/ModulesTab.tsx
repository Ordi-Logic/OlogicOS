import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../../../components/Icon';
import { StatusDot, inputClass } from '../../../components/ui';
import { useInstances, useModules } from '../../../sdk/data';
import { useWindows } from '../../../store/windows';
import { tm } from '../../../i18n';
import { POCKET_GROUPS, groupOf, visible, worstStatus, type PocketGroup } from '../model';

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Onglet « Modules » : lanceur groupé par famille, avec pastille d'état par module. */
export function ModulesTab() {
  const { t } = useTranslation();
  const { data: modules = [] } = useModules();
  const { data: instances = [] } = useInstances();
  const open = useWindows((s) => s.open);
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
                <button data-testid={`pocket-module-${m.id}`} onClick={() => open({ appId: 'workspace', moduleId: m.id })}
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
