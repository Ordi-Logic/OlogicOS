import { lazy, Suspense, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../auth/session';
import { Icon } from '../components/Icon';
import { useSystemNav } from '../store/updater';

const sections = [
  { id: 'profile', icon: 'user', admin: false, C: lazy(() => import('./system/ProfileSection')) },
  { id: 'users', icon: 'shield', admin: true, C: lazy(() => import('./system/UsersSection')) },
  { id: 'integrations', icon: 'plug', admin: true, C: lazy(() => import('./system/IntegrationsSection')) },
  { id: 'updates', icon: 'download', admin: true, C: lazy(() => import('./system/UpdatesSection')) },
  { id: 'license', icon: 'key', admin: true, C: lazy(() => import('./system/LicenseSection')) },
  { id: 'satellites', icon: 'server', admin: true, C: lazy(() => import('./system/SatellitesSection')) },
  { id: 'modules', icon: 'layers', admin: true, C: lazy(() => import('./system/ModulesSection')) },
  { id: 'general', icon: 'sliders', admin: true, C: lazy(() => import('./system/GeneralSection')) },
  { id: 'performance', icon: 'activity', admin: true, C: lazy(() => import('./system/PerformanceSection')) },
  { id: 'ai', icon: 'cpu', admin: true, C: lazy(() => import('./system/AiMcpSection')) },
  { id: 'audit', icon: 'list', admin: true, C: lazy(() => import('./system/AuditSection')) },
] as const;

/** Paramètres système : le profil est ouvert à tous ; les autres sections sont réservées à l'admin (et refusées par le serveur). */
export default function SystemSettingsApp() {
  const { t } = useTranslation();
  const isAdmin = useAuth((s) => s.user?.role === 'admin');
  const visible = sections.filter((s) => !s.admin || isAdmin);
  const [id, setId] = useState<(typeof sections)[number]['id']>('profile');
  const requested = useSystemNav((n) => n.section);
  useEffect(() => {
    if (requested && isAdmin) { setId(requested as typeof id); useSystemNav.getState().clear(); }
  }, [requested, isAdmin]);
  const current = visible.find((s) => s.id === id) ?? visible[0];
  const C = current.C;
  return (
    <div className="flex h-full min-h-0">
      <nav aria-label={t('system.nav')} className="flex w-48 shrink-0 flex-col gap-0.5 border-r border-hud-border p-2">
        {visible.map((s) => (
          <button key={s.id} aria-current={current.id === s.id ? 'page' : undefined} onClick={() => setId(s.id)}
            className={`flex items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm ${current.id === s.id ? 'bg-hud-accent/20 text-hud-primary' : 'hover:bg-hud-accent/10'}`}>
            <Icon name={s.icon} size={15} />{t(`system.sections.${s.id}`)}
          </button>
        ))}
      </nav>
      <div className="min-w-0 flex-1 overflow-y-auto p-5">
        <h2 className="mb-4 text-base font-semibold text-hud-primary">{t(`system.sections.${current.id}`)}</h2>
        <Suspense fallback={<p className="text-sm text-hud-muted">{t('common.loading')}</p>}><C /></Suspense>
      </div>
    </div>
  );
}
