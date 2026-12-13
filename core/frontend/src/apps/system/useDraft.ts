import { useEffect, useState } from 'react';

/** Brouillon local d'une section de paramètres ; `diff()` ne renvoie que les clés modifiées (PATCH partiel). */
export function useDraft<T extends object>(source: T | undefined) {
  const [draft, setDraft] = useState<T | undefined>(source);
  useEffect(() => { setDraft(source); }, [source]);
  const set = <K extends keyof T>(k: K, v: T[K]) => setDraft((d) => (d ? { ...d, [k]: v } : d));
  const diff = (): Partial<T> => {
    const out: Partial<T> = {};
    if (!draft || !source) return out;
    for (const k of Object.keys(draft) as (keyof T)[]) if (JSON.stringify(draft[k]) !== JSON.stringify(source[k])) out[k] = draft[k];
    return out;
  };
  return { draft, set, diff };
}
