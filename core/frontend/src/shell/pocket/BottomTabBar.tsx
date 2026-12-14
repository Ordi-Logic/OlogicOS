import { useTranslation } from 'react-i18next';
import { Icon } from '../../components/Icon';
import { POCKET_TABS, type PocketTab } from './model';

/** Barre d'onglets fixe en bas d'écran, respectueuse des zones sûres iOS/Android. */
export function BottomTabBar({ tab, onChange, badge }: { tab: PocketTab; onChange: (t: PocketTab) => void; badge: number }) {
  const { t } = useTranslation();
  return (
    <nav aria-label={t('pocket.nav')} className="hud-glass-strong shrink-0 border-t border-hud-border pb-[env(safe-area-inset-bottom)]">
      <div role="tablist" className="grid grid-cols-4">
        {POCKET_TABS.map(({ id, icon }) => (
          <button key={id} role="tab" aria-selected={tab === id} data-testid={`pocket-tab-${id}`} onClick={() => onChange(id)}
            className={`relative flex min-h-14 flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-medium transition ${tab === id ? 'text-hud-primary' : 'text-hud-muted'}`}>
            <span className={`grid h-7 w-12 place-items-center rounded-full transition ${tab === id ? 'bg-hud-accent/20 shadow-hud-glow' : ''}`}><Icon name={icon} size={19} /></span>
            <span className="max-w-full truncate">{t(`pocket.tabs.${id}`)}</span>
            {id === 'urgence' && badge > 0 && <span className="absolute right-[22%] top-1.5 grid h-4 min-w-4 place-items-center rounded-full bg-hud-danger px-1 text-[10px] font-bold text-white">{badge > 9 ? '9+' : badge}</span>}
          </button>
        ))}
      </div>
    </nav>
  );
}
