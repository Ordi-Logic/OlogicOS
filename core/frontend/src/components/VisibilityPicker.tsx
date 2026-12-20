import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from './Icon';

export type Visibility = 'private' | 'shared';

interface Props {
  value: Visibility;
  onChange: (v: Visibility) => void;
  disabled?: boolean;
  /** Clé i18n de l'indication affichée sous le sélecteur (défaut : `visibility.hint`). */
  hintKey?: string;
}

/** Sélecteur Privé / Partagé commun (instances, coffre-fort, bureaux). Textes i18n, couleurs via tokens `hud-*`. */
export function VisibilityPicker({ value, onChange, disabled, hintKey = 'visibility.hint' }: Props) {
  const { t } = useTranslation();
  const uid = useId();
  return (
    <fieldset className="flex flex-col gap-1 rounded-md border border-hud-border p-3" disabled={disabled}>
      <legend className="hud-label px-1">{t('visibility.label')}</legend>
      <div role="radiogroup" aria-label={t('visibility.label')} className="flex gap-2">
        {(['private', 'shared'] as const).map((v) => (
          <label key={v} htmlFor={`${uid}-${v}`}
            className={`flex cursor-pointer items-center gap-1.5 rounded border px-2.5 py-1 text-sm ${value === v ? 'border-hud-accent text-hud-primary' : 'border-hud-border text-hud-muted'}`}>
            <input id={`${uid}-${v}`} type="radio" name={uid} className="sr-only" checked={value === v} onChange={() => onChange(v)} />
            <Icon name={v === 'private' ? 'lock' : 'globe'} size={14} />{t(`visibility.${v}`)}
          </label>
        ))}
      </div>
      <p className="text-xs text-hud-muted">{t(hintKey)}</p>
    </fieldset>
  );
}

/** Pastille de visibilité pour les listes. */
export function VisibilityBadge({ value }: { value: Visibility | undefined }) {
  const { t } = useTranslation();
  if (!value) return null;
  return (
    <span className="inline-flex items-center gap-1 rounded border border-hud-border px-1.5 py-0.5 text-[11px] font-normal text-hud-muted" title={t(`visibility.${value}Hint`)}>
      <Icon name={value === 'private' ? 'lock' : 'globe'} size={11} />{t(`visibility.${value}`)}
    </span>
  );
}
