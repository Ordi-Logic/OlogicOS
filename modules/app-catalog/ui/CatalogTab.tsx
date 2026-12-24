import { Button, Icon, inputClass } from '@ologicos/sdk';
import { filterApps, NO_FILTER, PLATFORMS, text, type AppEntry, type Filters, type Platform, type Source } from './api';
import { Badge, useT } from './common';

function Card({ app, canDeploy, admin, onDeploy, onDuplicate, onEdit }: { app: AppEntry; canDeploy: boolean; admin: boolean; onDeploy: () => void; onDuplicate: () => void; onEdit: () => void }) {
  const { t, i18n } = useT();
  return (
    <li data-testid={`app-${app.id}`} className="flex flex-col gap-2 rounded-lg border border-hud-border bg-hud-surface p-3">
      <div className="flex items-start gap-2">
        <Icon name={app.icon} size={22} className="mt-0.5 shrink-0 text-hud-primary" />
        <h3 className="min-w-0 flex-1 font-medium">{text(app.name, i18n.language)}</h3>
        <span className="hud-label shrink-0">{t(`source.${app.source}`)}</span>
      </div>
      <p className="flex-1 text-xs text-hud-muted">{text(app.description, i18n.language)}</p>
      <p className="flex flex-wrap gap-1" aria-label={t('platforms')}>
        {PLATFORMS.filter((p) => app.platforms[p]).map((p) => <Badge key={p} tone="accent">{t(`platform.${p}`)}</Badge>)}
        {app.status === 'draft' && <Badge tone="warn">{t('status.draft')}</Badge>}
      </p>
      <p className="text-xs">{app.manageable ? <span className="text-hud-ok">{t('card.managed')}</span> : app.moduleId && !app.moduleLoaded ? <span className="text-hud-warn">{t('card.moduleMissing')}</span> : <span className="text-hud-muted">{t('card.unmanaged')}</span>}</p>
      <div className="flex flex-wrap gap-2">
        {canDeploy && app.status === 'published' && <Button variant="primary" onClick={onDeploy}>{t('card.deploy')}</Button>}
        {admin && app.source === 'custom' && <Button onClick={onEdit}>{t('card.edit')}</Button>}
        {admin && <Button onClick={onDuplicate}>{t('card.duplicate')}</Button>}
      </div>
    </li>
  );
}

export function CatalogTab({ apps, categories, filters, setFilters, canDeploy, admin, onDeploy, onDuplicate, onEdit }: {
  apps: AppEntry[]; categories: string[]; filters: Filters; setFilters: (f: Filters) => void; canDeploy: boolean; admin: boolean; onDeploy: (a: AppEntry) => void; onDuplicate: (a: AppEntry) => void; onEdit: (a: AppEntry) => void;
}) {
  const { t, i18n } = useT();
  const list = filterApps(apps, filters);
  const linked = filters.moduleId && apps.find((a) => a.moduleId === filters.moduleId && a.source === 'module');
  const set = (p: Partial<Filters>) => setFilters({ ...filters, ...p });
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        <input type="search" aria-label={t('search')} placeholder={t('search')} className={`${inputClass} !w-auto min-w-48 flex-1`} value={filters.query} onChange={(e) => set({ query: e.target.value })} />
        <select aria-label={t('filter.platform')} className={`${inputClass} !w-auto`} value={filters.platform} onChange={(e) => set({ platform: e.target.value as Platform | 'all' })}><option value="all">{t('filter.allPlatforms')}</option>{PLATFORMS.map((p) => <option key={p} value={p}>{t(`platform.${p}`)}</option>)}</select>
        <select aria-label={t('filter.category')} className={`${inputClass} !w-auto`} value={filters.category} onChange={(e) => set({ category: e.target.value })}><option value="all">{t('filter.allCategories')}</option>{categories.map((c) => <option key={c} value={c}>{t(`category.${c}`, { defaultValue: c })}</option>)}</select>
        <select aria-label={t('filter.source')} className={`${inputClass} !w-auto`} value={filters.source} onChange={(e) => set({ source: e.target.value as Source | 'all' })}><option value="all">{t('filter.allSources')}</option>{(['module', 'builtin', 'custom'] as const).map((s) => <option key={s} value={s}>{t(`source.${s}`)}</option>)}</select>
      </div>
      {filters.moduleId && <p className="flex items-center gap-2 text-sm">{t('filter.module', { name: linked ? text(linked.name, i18n.language) : filters.moduleId })}<Button onClick={() => set({ moduleId: null })}>{t('filter.showAll')}</Button></p>}
      {list.length === 0 ? <div className="flex items-center gap-2 text-sm text-hud-muted">{t('empty')}<Button onClick={() => setFilters(NO_FILTER)}>{t('filter.showAll')}</Button></div> : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-3">{list.map((a) => <Card key={a.id} app={a} canDeploy={canDeploy} admin={admin} onDeploy={() => onDeploy(a)} onDuplicate={() => onDuplicate(a)} onEdit={() => onEdit(a)} />)}</ul>
      )}
    </div>
  );
}
