/** Messages de confirmation demandés par les Workspaces ayant du travail non enregistré (une fenêtre par module). */
const guards = new Map<string, string>();

export function setCloseGuard(moduleId: string, message: string | null): void {
  if (message === null) guards.delete(moduleId);
  else guards.set(moduleId, message);
}

/** Vrai si la fenêtre du module peut se fermer : aucune garde, ou l'utilisateur confirme. */
export function confirmClose(moduleId: string): boolean {
  const message = guards.get(moduleId);
  return message === undefined || window.confirm(message);
}
