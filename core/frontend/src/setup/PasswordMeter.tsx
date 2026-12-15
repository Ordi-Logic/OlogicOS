import { useTranslation } from 'react-i18next';
import { passwordStrength } from './strength';

const BAR = ['bg-hud-danger', 'bg-hud-danger', 'bg-hud-warn', 'bg-hud-ok', 'bg-hud-ok'];

export function PasswordMeter({ password }: { password: string }) {
  const { t } = useTranslation();
  const s = passwordStrength(password);
  return (
    <div className="flex items-center gap-2" aria-live="polite">
      <div className="flex flex-1 gap-1" role="meter" aria-valuemin={0} aria-valuemax={4} aria-valuenow={s} aria-label={t('wizard.admin.strengthLabel')}>
        {[1, 2, 3, 4].map((i) => <span key={i} className={`h-1.5 flex-1 rounded-full ${s >= i ? BAR[s] : 'bg-hud-border'}`} />)}
      </div>
      <span className="w-20 text-right text-xs text-hud-muted">{password ? t(`wizard.admin.strength.${s}`) : ''}</span>
    </div>
  );
}
