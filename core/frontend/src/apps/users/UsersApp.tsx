import { lazy, Suspense, useState } from 'react';
import { useTranslation } from 'react-i18next';

const UsersTab = lazy(() => import('./UsersTab'));
const GroupsTab = lazy(() => import('./GroupsTab'));
const TABS = ['users', 'groups'] as const;

/** Gestion des comptes et des groupes (admin seulement ; chaque route est aussi refusée côté serveur). */
export default function UsersApp() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<(typeof TABS)[number]>('users');
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div role="tablist" aria-label={t('apps.users')} className="flex shrink-0 gap-1 border-b border-hud-border px-3 pt-2">
        {TABS.map((id) => (
          <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
            className={`rounded-t-md px-3 py-2 text-sm ${tab === id ? 'bg-hud-accent/20 text-hud-primary' : 'hover:bg-hud-accent/10'}`}>{t(`usersApp.tabs.${id}`)}</button>
        ))}
      </div>
      <div role="tabpanel" className="min-h-0 flex-1 overflow-y-auto p-5">
        <Suspense fallback={<p className="text-sm text-hud-muted">{t('common.loading')}</p>}>{tab === 'users' ? <UsersTab /> : <GroupsTab />}</Suspense>
      </div>
    </div>
  );
}
