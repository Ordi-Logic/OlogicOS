/** Nom de couleur stocké (`series-N`, `warn`, `danger`) → variable CSS du thème (aucun hex dans le module). */
export const colorVar = (name: string | undefined): string => {
  if (name === 'warn') return 'var(--hud-warn)';
  if (name === 'danger') return 'var(--hud-danger)';
  const m = /^series-([1-6])$/.exec(name ?? '');
  return `var(--hud-series-${m ? m[1] : '1'})`;
};
