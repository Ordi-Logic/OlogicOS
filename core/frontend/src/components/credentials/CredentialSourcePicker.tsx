import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../auth/session';
import { Button, inputClass } from '../ui';
import { CredentialModal } from '../../apps/vault/CredentialModal';
import { vaultApi, type Credential, type CredentialType } from '../../apps/vault/api';
import type { CredentialSlot } from '../../types';
import type { VaultBindings } from './useVaultBindings';

interface Props {
  vault: VaultBindings;
  /** Opérateur : ne peut que choisir une entrée du coffre (ni retour au local, ni création). */
  bindOnly?: boolean;
}

/** Sélecteur « Identifiant local / Depuis le Coffre-Fort OlogicOS », un bloc par slot déclaré par le module. */
export function CredentialSourcePicker({ vault, bindOnly = false }: Props) {
  const { t, i18n } = useTranslation();
  const isAdmin = useAuth((s) => s.user?.role === 'admin');
  const [items, setItems] = useState<Credential[]>([]);
  const [error, setError] = useState(false);
  const [creating, setCreating] = useState<CredentialSlot | null>(null);
  const enabled = vault.slots.length > 0;
  const load = useCallback(() => {
    vaultApi.list().then((l) => { setItems(l); setError(false); }, () => setError(true));
  }, []);
  useEffect(() => { if (enabled) load(); }, [enabled, load]);
  if (!enabled) return null;

  const lang = i18n.language.startsWith('en') ? 'en' : 'fr';
  return (
    <div className="flex flex-col gap-2">
      {vault.slots.map((slot) => {
        const choice = vault.choiceOf(slot.id);
        const types = slot.accepts.map((a) => a.type as CredentialType);
        const options = items.filter((c) => c.canUse && types.includes(c.type));
        const label = slot.label[lang];
        const bound = vault.boundOf(slot.id);
        return (
          <fieldset key={slot.id} className="flex flex-col gap-2 rounded-md border border-hud-border p-2.5" data-testid={`credential-slot-${slot.id}`}>
            <legend className="hud-label px-1">{t('vault.picker.legend', { slot: label })}</legend>
            {!bindOnly && (
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm" role="radiogroup" aria-label={label}>
                <label className="flex items-center gap-2"><input type="radio" checked={choice === null} onChange={() => vault.choose(slot.id, null)} className="accent-[var(--hud-accent)]" />{t('vault.picker.local')}</label>
                <label className="flex items-center gap-2"><input type="radio" checked={choice !== null} onChange={() => vault.choose(slot.id, bound ?? '')} className="accent-[var(--hud-accent)]" />{t('vault.picker.vault')}</label>
              </div>
            )}
            {(choice !== null || bindOnly) && (
              <div className="flex flex-wrap items-center gap-2">
                <select className={`${inputClass} !w-auto min-w-0 flex-1`} aria-label={t('vault.picker.select', { slot: label })} value={choice ?? ''} onChange={(e) => vault.choose(slot.id, e.target.value)}>
                  <option value="">{t('vault.picker.placeholder')}</option>
                  {bound && !options.some((c) => c.id === bound) && <option value={bound}>{t('vault.picker.current')}</option>}
                  {options.map((c) => <option key={c.id} value={c.id}>{c.label}{c.usernamePreview ? ` (${c.usernamePreview})` : ''}</option>)}
                </select>
                {!bindOnly && <Button onClick={() => setCreating(slot)}>{t('vault.picker.create')}</Button>}
              </div>
            )}
            {!bindOnly && choice !== null && choice !== '' && choice === bound && (
              vault.isTouched(slot.id)
                ? <p className="text-xs text-hud-ok">{t('vault.picker.reconfirmed')}</p>
                : (
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="min-w-0 flex-1 text-xs text-hud-muted">{t('vault.picker.reconfirmHint')}</p>
                    <Button onClick={() => vault.choose(slot.id, bound)}>{t('vault.picker.reconfirm')}</Button>
                  </div>
                )
            )}
            {!bindOnly && choice === null && bound && <p className="text-xs text-hud-warn">{t('vault.picker.detachHint')}</p>}
          </fieldset>
        );
      })}
      {error && <p role="alert" className="text-xs text-hud-danger">{t('vault.picker.loadError')}</p>}
      {creating && (
        <CredentialModal isAdmin={isAdmin} allowedTypes={[...new Set(creating.accepts.map((a) => a.type as CredentialType))]} onClose={() => setCreating(null)}
          onSaved={(c) => { setItems((l) => [...l, c]); vault.choose(creating.id, c.id); setCreating(null); }} />
      )}
    </div>
  );
}
