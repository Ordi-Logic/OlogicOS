import { useEffect, useRef } from 'react';

/** Bouton Retour du téléphone : une seule entrée d'historique « garde » tant qu'un écran peut être refermé. */
interface Layer { priority: number; back: () => void }
const layers = new Set<Layer>();
let ignored = 0;
const armed = () => (window.history.state as { pocketGuard?: boolean } | null)?.pocketGuard === true;

function sync() {
  queueMicrotask(() => {
    if (ignored) return; // un retour est en cours : `onPop` resynchronisera
    if (layers.size && !armed()) window.history.pushState({ pocketGuard: true }, '');
    else if (!layers.size && armed()) { ignored++; window.history.back(); }
  });
}

function onPop() {
  if (ignored) { ignored--; sync(); return; }
  [...layers].sort((a, b) => a.priority - b.priority).pop()?.back();
  // Après le rendu : un écran resté ouvert (fermeture refusée, fenêtre en dessous) reprend une garde.
  setTimeout(sync, 0);
}
if (typeof window !== 'undefined') window.addEventListener('popstate', onPop);

/** Tant que `active`, le Retour du téléphone appelle `back` (la priorité la plus haute d'abord). */
export function useBackLayer(active: boolean, priority: number, back: () => void): void {
  const ref = useRef(back);
  ref.current = back;
  useEffect(() => {
    if (!active) return;
    const layer: Layer = { priority, back: () => ref.current() };
    layers.add(layer);
    sync();
    return () => { layers.delete(layer); sync(); };
  }, [active, priority]);
}
