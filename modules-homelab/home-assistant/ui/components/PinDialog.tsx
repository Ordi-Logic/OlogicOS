import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass } from '@ologicos/sdk';
import { CATEGORIES, nameOf, type Category, type Entity } from '../useHomeAssistant';

/** Étiquette personnalisée + catégorie d'une entité épinglée (affichée dans le widget du bureau). */
export default function PinDialog({ entity, onConfirm, onCancel }: { entity: Entity; onConfirm: (label: string, category: Category) => void; onCancel: () => void }) {
  const { t } = useTranslation('mod:home-assistant');
  const [label, setLabel] = useState('');
  const [category, setCategory] = useState<Category>(entity.domain === 'climate' ? 'climate' : entity.domain === 'sensor' ? 'energy' : 'quick-actions');
  return (
    <div role="dialog" aria-modal="true" aria-label={t('pin.dialogTitle', { name: nameOf(entity) })} className="fixed inset-0 z-50 grid place-items-center bg-hud-bg/70">
      <form className="flex w-80 max-w-full flex-col gap-3 rounded-md border border-hud-accent bg-hud-surface p-4 shadow-hud-glow" onSubmit={(e) => { e.preventDefault(); onConfirm(label.trim(), category); }}>
        <h3 className="text-sm text-hud-primary">{t('pin.dialogTitle', { name: nameOf(entity) })}</h3>
        <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('pin.label')}</span>
          <input className={inputClass} maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('pin.category')}</span>
          <select className={inputClass} value={category} onChange={(e) => setCategory(e.target.value as Category)}>
            {CATEGORIES.map((c) => <option key={c} value={c}>{t(`categories.${c}`)}</option>)}
          </select>
        </label>
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onCancel}>{t('cancel')}</Button>
          <Button type="submit" variant="primary">{t('pin.confirm')}</Button>
        </div>
      </form>
    </div>
  );
}
