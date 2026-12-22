import { Suspense, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Icon, IconButton, inputClass, useIsPocket, useWorkspaceHandoff } from '@ologicos/sdk';
import { toggleFavorite, useFavorites } from './favorites';
import { CATEGORIES, TOOLS, type Tool } from './registry';

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export default function Workspace() {
  const { t } = useTranslation('mod:it-tools');
  const pocket = useIsPocket();
  const favorites = useFavorites();
  const [activeId, setActiveId] = useState(TOOLS[0].id);
  // Les outils visités restent montés (masqués) : changer d'outil ne fait pas perdre la saisie. `nonce` sert au bouton Réinitialiser.
  const [visited, setVisited] = useState<Record<string, number>>({ [TOOLS[0].id]: 0 });
  const [query, setQuery] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);

  const select = (id: string) => {
    if (!TOOLS.some((x) => x.id === id)) return;
    setActiveId(id);
    setVisited((v) => (id in v ? v : { ...v, [id]: 0 }));
  };
  useWorkspaceHandoff('it-tools', (h) => { if (h.prompt) select(h.prompt); });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== 'k') return;
      // Seulement quand le focus est dans cette fenêtre, ou nulle part : ne pas voler Ctrl+K aux autres applications.
      const focused = document.activeElement;
      if (focused && focused !== document.body && !root.current?.contains(focused)) return;
      e.preventDefault();
      search.current?.focus();
      search.current?.select();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const q = fold(query.trim());
  const shown = q ? TOOLS.filter((x) => fold(`${t(`tools.${x.id}.name`)} ${t(`tools.${x.id}.keywords`)}`).includes(q)) : TOOLS;
  const active = TOOLS.find((x) => x.id === activeId)!;
  const favTools = shown.filter((x) => favorites.includes(x.id));

  const item = (x: Tool, group: string) => (
    <li key={`${group}-${x.id}`}>
      <button type="button" onClick={() => select(x.id)} aria-current={x.id === activeId ? 'page' : undefined} data-testid={`it-nav-${group}-${x.id}`}
        className={`w-full rounded-md px-2 py-1.5 text-left text-xs transition ${x.id === activeId ? 'bg-hud-accent/20 text-hud-primary' : 'text-hud-text hover:bg-hud-accent/10'}`}>
        {t(`tools.${x.id}.name`)}
      </button>
    </li>
  );
  const section = (key: string, title: string, list: Tool[]) => list.length > 0 && (
    <section key={key}>
      <h3 className="hud-label px-2 pb-1">{title}</h3>
      <ul className="flex flex-col gap-0.5">{list.map((x) => item(x, key))}</ul>
    </section>
  );
  const isFav = favorites.includes(activeId);

  return (
    <div ref={root} tabIndex={-1} className={`flex h-full min-h-0 text-hud-text outline-none ${pocket ? 'flex-col' : ''}`}>
      <aside className={`flex shrink-0 flex-col gap-3 border-hud-border p-2 ${pocket ? 'max-h-[40%] border-b' : 'w-60 border-r'}`}>
        <input ref={search} type="search" className={inputClass} value={query} data-testid="it-search"
          placeholder={t('workspace.search')} aria-label={t('workspace.search')}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && shown.length) select(shown[0].id);
            if (e.key === 'Escape') setQuery('');
          }} />
        <nav aria-label={t('workspace.tools')} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
          {section('favorites', t('categories.favorites'), favTools)}
          {CATEGORIES.map((c) => section(c, t(`categories.${c}`), shown.filter((x) => x.category === c)))}
          {shown.length === 0 && <p className="px-2 text-xs text-hud-muted">{t('workspace.noResult')}</p>}
        </nav>
      </aside>
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex flex-wrap items-center gap-2 border-b border-hud-border px-4 py-2">
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-hud-primary" data-testid="it-title">{t(`tools.${activeId}.name`)}</h2>
          <span data-testid="it-badge" className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] ${active.backend ? 'border-hud-warn/50 text-hud-warn' : 'border-hud-ok/50 text-hud-ok'}`}>
            <Icon name={active.backend ? 'server' : 'shield'} size={12} />
            {t(active.backend ? 'workspace.badgeBackend' : 'workspace.badgeLocal')}
          </span>
          <IconButton icon="star" label={t(isFav ? 'workspace.unfavorite' : 'workspace.favorite')} aria-pressed={isFav} className={isFav ? '!text-hud-warn' : ''} onClick={() => toggleFavorite(activeId)} />
          <Button className="!px-2 !py-1 !text-xs" onClick={() => setVisited((v) => ({ ...v, [activeId]: v[activeId] + 1 }))}>
            {t('common.reset')}
          </Button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {TOOLS.filter((x) => x.id in visited).map((x) => (
            <div key={`${x.id}-${visited[x.id]}`} hidden={x.id !== activeId} data-testid={`it-tool-${x.id}`}>
              <Suspense fallback={<p className="text-xs text-hud-muted">{t('common.loading')}</p>}>
                <x.Component />
              </Suspense>
            </div>
          ))}
        </div>
      </main>
    </div>
  );
}
