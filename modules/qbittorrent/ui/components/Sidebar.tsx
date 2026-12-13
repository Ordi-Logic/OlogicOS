import { useTranslation } from 'react-i18next';
import { FILTERS, type Filter, type Snapshot, type View } from '../useQbit';

const countOf = (c: Snapshot['counts'], f: Filter) => ({ all: c.total, downloading: c.downloading, completed: c.completed, paused: c.paused, active: c.active, errored: c.errored })[f];

export default function Sidebar({ snapshot, view, onChange }: { snapshot: Snapshot; view: View; onChange: (v: Partial<View>) => void }) {
  const { t } = useTranslation('mod:qbittorrent');
  const cats = Object.keys(snapshot.categories).sort();
  const item = (active: boolean, label: string, count: number | undefined, onClick: () => void, key: string) => (
    <li key={key}>
      <button type="button" aria-pressed={active} onClick={onClick}
        className={`flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left text-sm ${active ? 'bg-hud-accent/20 text-hud-primary' : 'text-hud-text hover:bg-hud-accent/10'}`}>
        <span className="truncate">{label}</span>{count !== undefined && <span className="text-xs tabular-nums text-hud-muted">{count}</span>}
      </button>
    </li>
  );
  return (
    <nav aria-label={t('sidebar.label')} className="flex w-48 shrink-0 flex-col gap-3 overflow-auto" data-testid="qbit-sidebar">
      <section><h3 className="hud-label mb-1">{t('sidebar.status')}</h3>
        <ul>{FILTERS.map((f) => item(view.filter === f, t(`filters.${f}`), countOf(snapshot.counts, f), () => onChange({ filter: f }), f))}</ul></section>
      <section><h3 className="hud-label mb-1">{t('sidebar.categories')}</h3>
        <ul>
          {item(view.category === null, t('sidebar.allCategories'), undefined, () => onChange({ category: null }), '__all')}
          {item(view.category === '', t('sidebar.uncategorized'), snapshot.torrents.filter((x) => !x.category).length, () => onChange({ category: '' }), '__none')}
          {cats.map((c) => item(view.category === c, c, snapshot.torrents.filter((x) => x.category === c).length, () => onChange({ category: c }), `c:${c}`))}
        </ul></section>
      <section><h3 className="hud-label mb-1">{t('sidebar.tags')}</h3>
        <ul>
          {item(view.tag === null, t('sidebar.allTags'), undefined, () => onChange({ tag: null }), '__all')}
          {snapshot.tags.map((g) => item(view.tag === g, g, snapshot.torrents.filter((x) => x.tags.includes(g)).length, () => onChange({ tag: g }), `t:${g}`))}
        </ul></section>
    </nav>
  );
}
