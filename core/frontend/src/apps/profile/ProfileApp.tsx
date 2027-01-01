import { lazy, Suspense, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { create } from 'zustand';
import { useAuth } from '../../auth/session';
import { Avatar } from '../../components/Avatar';
import { Icon } from '../../components/Icon';
import { useIsPocket } from '../../shell/pocket/context';

const sections = [
  { id: 'identity', icon: 'user', C: lazy(() => import('./IdentitySection')) },
  { id: 'contact', icon: 'mail', C: lazy(() => import('./ContactSection')) },
  { id: 'credentials', icon: 'key', C: lazy(() => import('./CredentialsSection')) },
  { id: 'preferences', icon: 'sliders', C: lazy(() => import('./PreferencesSection')) },
  { id: 'notifications', icon: 'bell', C: lazy(() => import('./NotificationsSection')) },
  { id: 'security', icon: 'shield', C: lazy(() => import('./SecuritySection')) },
  { id: 'extension', icon: 'plug', C: lazy(() => import('./ExtensionSection')) },
] as const;
type SectionId = (typeof sections)[number]['id'];

/** Navigation externe : ouvrir directement une section (ex. 2FA obligatoire). */
export const useProfileNav = create<{ section: SectionId | null; go: (s: SectionId) => void; clear: () => void }>((set) => ({ section: null, go: (section) => set({ section }), clear: () => set({ section: null }) }));

/** Mon profil : identité, coordonnées, identifiants (OlogicOS, SMB), préférences, notifications, sécurité. Ouvert à tout rôle connecté. */
export default function ProfileApp() {
  const { t } = useTranslation();
  const user = useAuth((s) => s.user)!;
  const pocket = useIsPocket();
  const [id, setId] = useState<SectionId>('identity');
  const requested = useProfileNav((n) => n.section);
  useEffect(() => { if (requested) { setId(requested); useProfileNav.getState().clear(); } }, [requested]);
  const current = sections.find((s) => s.id === id) ?? sections[0];
  const C = current.C;
  const btn = (s: (typeof sections)[number]) => `flex items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm ${pocket ? 'min-h-11 shrink-0' : ''} ${current.id === s.id ? 'bg-hud-accent/20 text-hud-primary' : 'hover:bg-hud-accent/10'}`;
  return (
    <div className={`flex h-full min-h-0 ${pocket ? 'flex-col' : ''}`}>
      <nav aria-label={t('profile.nav')} className={pocket ? 'hud-scroll-x flex shrink-0 gap-1 overflow-x-auto border-b border-hud-border p-2' : 'flex w-52 shrink-0 flex-col gap-0.5 border-r border-hud-border p-2'}>
        {!pocket && (
          <div className="mb-2 flex items-center gap-2 px-1.5 py-1.5">
            <Avatar user={user} size={36} />
            <div className="min-w-0"><p className="truncate text-sm">{user.displayName ?? user.email}</p><p className="truncate text-xs text-hud-muted">{user.email}</p></div>
          </div>
        )}
        {sections.map((s) => (
          <button key={s.id} aria-current={current.id === s.id ? 'page' : undefined} onClick={() => setId(s.id)} className={btn(s)}>
            <Icon name={s.icon} size={15} />{t(`profile.sections.${s.id}`)}
          </button>
        ))}
      </nav>
      <div className="min-w-0 flex-1 overflow-y-auto p-5">
        <h2 className="mb-4 text-base font-semibold text-hud-primary">{t(`profile.sections.${current.id}`)}</h2>
        <Suspense fallback={<p className="text-sm text-hud-muted">{t('common.loading')}</p>}><C /></Suspense>
      </div>
    </div>
  );
}
