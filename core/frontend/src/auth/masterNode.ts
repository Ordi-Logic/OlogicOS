import { create } from 'zustand';

/** Nœud qui sert cette page : `standby` = il relaie vers le maître actif ; `switching` = aucun maître actif pour l'instant. */
export interface NodeInfo { role: 'primary' | 'secondary'; state: 'active' | 'standby'; switching: boolean; active: 'primary' | 'secondary' | null }
export const useMasterNode = create<{ info: NodeInfo | null; switching: boolean }>(() => ({ info: null, switching: false }));

export const isSwitching = (status: number, body: unknown): boolean => status === 503 && (body as { error?: string } | null)?.error === 'MASTER_SWITCHING';
export const noteSwitching = (): void => { if (!useMasterNode.getState().switching) useMasterNode.setState({ switching: true }); };

/** Sonde publique du nœud ; muette si la réponse n'est pas exploitable (hors ligne, ancienne version). */
export async function probeNode(): Promise<void> {
  try {
    const res = await fetch('/api/node', { credentials: 'same-origin' });
    if (!res.ok) return;
    const b = (await res.json()) as Partial<NodeInfo> | null;
    if (b?.state !== 'active' && b?.state !== 'standby') return;
    useMasterNode.setState({ info: b as NodeInfo, switching: b.switching === true });
  } catch { /* hors ligne : signalé par son propre bandeau */ }
}
