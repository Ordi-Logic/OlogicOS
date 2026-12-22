import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass } from '@ologicos/sdk';
import { envClass, envOf, type Target } from './api';

/** Regroupe par source (module d'origine) ; « Bastion favoris » = instances propres + favoris de l'utilisateur. */
const GROUPS = [
  { key: 'linux-host-monitor', label: 'groups.linux' },
  { key: 'network-devices', label: 'groups.network' },
  { key: 'proxmox-ve', label: 'groups.proxmox' },
  { key: 'cisco-mobility-express', label: 'groups.wlc' },
  { key: 'ssh-bastion', label: 'groups.bastion' },
] as const;

export default function Sidebar({ targets, favorites, onOpen, onQuick, onToggleFavorite }: {
  targets: Target[]; favorites: string[]; onOpen: (t: Target) => void; onQuick: () => void; onToggleFavorite: (id: string) => void;
}) {
  const { t } = useTranslation('mod:ssh-bastion');
  const [q, setQ] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const tree = useMemo(() => {
    const f = q.trim().toLowerCase();
    const match = (x: Target) => !f || `${x.name} ${x.host} ${x.username}`.toLowerCase().includes(f);
    const known = new Set<string>(GROUPS.map((g) => g.key));
    const out = GROUPS.map((g) => ({ key: g.key as string, label: t(g.label), items: targets.filter((x) => x.sourceModule === g.key && match(x)) }));
    const others = targets.filter((x) => !known.has(x.sourceModule) && match(x));
    if (others.length) out.push({ key: '_other', label: t('groups.other'), items: others });
    const favs = targets.filter((x) => favorites.includes(x.id) && match(x));
    if (favs.length) out.unshift({ key: '_fav', label: t('groups.favorites'), items: favs });
    return out.filter((g) => g.items.length);
  }, [targets, favorites, q, t]);

  return (
    <nav className="flex h-full min-h-0 flex-col gap-2 border-r border-hud-border p-2" aria-label={t('sidebar.title')}>
      <input className={inputClass} aria-label={t('sidebar.filter')} placeholder={t('sidebar.filter')} value={q} onChange={(e) => setQ(e.target.value)} />
      <Button variant="primary" onClick={onQuick} data-testid="ssh-quick-open">{t('sidebar.quick')}</Button>
      <div className="min-h-0 flex-1 overflow-y-auto" role="tree">
        {tree.length === 0 && <p className="p-2 text-xs text-hud-muted">{t('sidebar.empty')}</p>}
        {tree.map((g) => (
          <div key={g.key} role="group" className="mb-1">
            <button type="button" className="flex w-full items-center gap-1 px-1 py-0.5 text-left text-xs uppercase tracking-wide text-hud-muted" aria-expanded={!collapsed[g.key]}
              onClick={() => setCollapsed((c) => ({ ...c, [g.key]: !c[g.key] }))}>
              <span aria-hidden>{collapsed[g.key] ? '▸' : '▾'}</span>{g.label}<span className="ml-auto">{g.items.length}</span>
            </button>
            {!collapsed[g.key] && g.items.map((x) => (
              <div key={`${g.key}-${x.id}`} role="treeitem" aria-selected={false} tabIndex={0}
                className={`group flex cursor-pointer items-center gap-1 rounded border-l-2 px-2 py-1 text-sm hover:bg-hud-surface ${envClass[envOf(x)].split(' ')[0]}`}
                onDoubleClick={() => onOpen(x)} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(x); }} title={`${x.username}@${x.host}:${x.port}`} data-testid="ssh-target">
                <span className="min-w-0 flex-1 truncate">{x.name}<span className="ml-1 text-xs text-hud-muted">{x.host}</span></span>
                <button type="button" className="text-hud-muted opacity-0 hover:text-hud-warn focus:opacity-100 group-hover:opacity-100" aria-label={favorites.includes(x.id) ? t('sidebar.unfavorite') : t('sidebar.favorite')}
                  aria-pressed={favorites.includes(x.id)} onClick={(e) => { e.stopPropagation(); onToggleFavorite(x.id); }}>{favorites.includes(x.id) ? '★' : '☆'}</button>
                <button type="button" className="text-hud-accent opacity-0 focus:opacity-100 group-hover:opacity-100" aria-label={t('sidebar.connect', { name: x.name })} onClick={(e) => { e.stopPropagation(); onOpen(x); }}>⏵</button>
              </div>
            ))}
          </div>
        ))}
      </div>
    </nav>
  );
}
