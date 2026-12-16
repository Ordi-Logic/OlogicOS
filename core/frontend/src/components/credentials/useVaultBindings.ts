// État « identifiant local / depuis le coffre » d'un formulaire d'instance. Les slots viennent du contexte posé par la
// modale d'instance du cœur : hors de ce contexte (assistant de premier démarrage, tests de modules), le hook est inerte.
import { createContext, useContext, useMemo, useState } from 'react';
import type { CredentialSlot, Instance } from '../../types';

export const CredentialSlotsContext = createContext<CredentialSlot[]>([]);

/** `null` = identifiant local ; `''` = coffre choisi, entrée pas encore sélectionnée ; sinon id de l'entrée. */
type Choice = string | null;

export interface VaultBindings {
  slots: CredentialSlot[];
  choiceOf: (slotId: string) => Choice;
  choose: (slotId: string, value: Choice) => void;
  /** Entrée déjà enregistrée sur l'instance pour ce slot. */
  boundOf: (slotId: string) => string | null;
  isTouched: (slotId: string) => boolean;
  /** Le champ de configuration `field` est-il fourni par le coffre (à masquer, à ne pas exiger) ? */
  covers: (field: string) => boolean;
  /** Un slot est en mode coffre sans entrée sélectionnée : l'enregistrement doit attendre. */
  incomplete: boolean;
  /** À étaler dans le corps de POST/PATCH /api/instances. */
  payload: () => { vaultBindings?: Record<string, string | null> };
  /** À étaler dans le corps de POST /api/modules/<id>/test-connection. */
  testPayload: () => { vaultBindings?: Record<string, string> };
}

export function useVaultBindings(instance?: Instance | null): VaultBindings {
  const slots = useContext(CredentialSlotsContext);
  const initial = instance?.vaultBindings;
  const [touched, setTouched] = useState<Record<string, Choice>>({});
  return useMemo(() => {
    const boundOf = (id: string) => initial?.[id] ?? null;
    const choiceOf = (id: string): Choice => (Object.hasOwn(touched, id) ? touched[id]! : boundOf(id));
    const fromVault = slots.filter((s) => choiceOf(s.id) !== null);
    const covered = new Set(fromVault.flatMap((s) => s.accepts.flatMap((a) => Object.values(a.map))));
    return {
      slots, choiceOf, boundOf,
      choose: (id, value) => setTouched((t) => ({ ...t, [id]: value })),
      isTouched: (id) => Object.hasOwn(touched, id),
      covers: (field) => covered.has(field),
      incomplete: fromVault.some((s) => choiceOf(s.id) === ''),
      payload: () => {
        const changes = Object.entries(touched).filter(([id, v]) => v !== '' && (v !== null || boundOf(id) !== null));
        return changes.length ? { vaultBindings: Object.fromEntries(changes) } : {};
      },
      testPayload: () => {
        const ids = fromVault.map((s) => [s.id, choiceOf(s.id)] as const).filter(([, v]) => v);
        return ids.length ? { vaultBindings: Object.fromEntries(ids) as Record<string, string> } : {};
      },
    };
  }, [slots, touched, initial]);
}
