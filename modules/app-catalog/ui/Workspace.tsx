import { useMemo, useState } from 'react';
import { useAuthRole, useWorkspaceHandoff } from '@ologicos/sdk';
import { errCode, MODULE_ID, NO_FILTER, text, useActions, useApp, useApps, type AppEntry, type Filters } from './api';
import { CatalogTab } from './CatalogTab';
import { Alert, useErrText, useT } from './common';
import { DeployDialog } from './DeployDialog';
import { DeploymentsTab } from './DeploymentsTab';
import { Editor } from './editor/Editor';
import { RecipesTab } from './RecipesTab';

type Tab = 'catalog' | 'deployments' | 'recipes';

function EditorLoader({ id, categories, onClose }: { id: string; categories: string[]; onClose: () => void }) {
  const { t } = useT(); const errText = useErrText();
  const q = useApp(id);
  // L'enregistrement rafraîchit la requête : l'éditeur garde l'état qu'il a reçu à l'ouverture.
  const [first, setFirst] = useState<typeof q.data>(undefined);
  if (q.data && !first) setFirst(q.data);
  if (first) return <Editor entry={first} categories={categories} onClose={onClose} />;
  return q.isError ? <Alert>{errText(errCode(q.error))}</Alert> : <p className="text-sm text-hud-muted">{t('loading')}</p>;
}

export default function Workspace() {
  const { t, i18n } = useT(); const errText = useErrText();
  const admin = useAuthRole(['admin']); const canDeploy = useAuthRole(['admin', 'operator']);
  const { data: apps, isError, error } = useApps();
  const { duplicate } = useActions();
  const [tab, setTab] = useState<Tab>('catalog');
  const [filters, setFilters] = useState<Filters>(NO_FILTER);
  const [deploying, setDeploying] = useState<AppEntry | null>(null);
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  // Ouvert depuis un module (« Déployer ») : montre ses recettes, sauf si une édition est en cours.
  useWorkspaceHandoff(MODULE_ID, (h) => { if (h.app && !editing) { setTab('catalog'); setFilters({ ...NO_FILTER, moduleId: h.app }); } });
  const categories = useMemo(() => [...new Set([...(apps ?? []).map((a) => a.category), 'custom'])].sort(), [apps]);
  const copy = (id: string) => duplicate.mutate(id, { onSuccess: (e) => { setTab('recipes'); setEditing(e.id); } });
  const tabs: Tab[] = ['catalog', ...(canDeploy ? ['deployments' as const] : []), ...(admin ? ['recipes' as const] : [])];

  if (editing) return <div className="h-full p-3 text-hud-text">{editing === 'new' ? <Editor entry={null} categories={categories} onClose={() => setEditing(null)} /> : <EditorLoader key={editing} id={editing} categories={categories} onClose={() => setEditing(null)} />}</div>;
  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-3 text-hud-text">
      <div role="tablist" aria-label={t('module.name')} className="flex gap-1 border-b border-hud-border">
        {tabs.map((k) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`}>{t(`tab.${k}`)}</button>)}
      </div>
      {duplicate.isError && <Alert>{errText(errCode(duplicate.error))}</Alert>}
      <div role="tabpanel" className="min-h-0 flex-1 overflow-auto">
        {tab === 'deployments' ? <DeploymentsTab admin={admin} />
          : isError ? <Alert>{errText(errCode(error))}</Alert> : !apps ? <p className="text-sm text-hud-muted">{t('loading')}</p>
            : tab === 'recipes' ? <RecipesTab apps={apps} duplicating={duplicate.isPending} onNew={() => setEditing('new')} onEdit={setEditing} onDuplicate={copy} />
              : <CatalogTab apps={apps} categories={categories} filters={filters} setFilters={setFilters} canDeploy={canDeploy} admin={admin} onDeploy={setDeploying} onDuplicate={(a) => copy(a.id)} onEdit={(a) => setEditing(a.id)} />}
      </div>
      {deploying && <DeployDialog recipeId={deploying.id} title={text(deploying.name, i18n.language)} onClose={() => setDeploying(null)} />}
    </div>
  );
}
