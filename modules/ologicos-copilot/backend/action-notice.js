// Texte d'une notification d'approbation : action et cible seulement. Elle s'affiche sur un téléphone, parfois verrouillé :
// jamais d'argument libre, seules les valeurs d'une liste fermée (`enum`) du schéma de l'outil précisent l'action.
const TITLE = { fr: 'Approbation requise', en: 'Approval required' };

export function actionNotice({ name, description, inputSchema, args, instanceName }) {
  const choices = Object.entries(inputSchema?.properties ?? {})
    .filter(([key, spec]) => Array.isArray(spec?.enum) && spec.enum.includes(args?.[key]))
    .map(([key]) => String(args[key]));
  const suffix = `${choices.length ? ` (${choices.join(', ')})` : ''}${instanceName ? ` — ${instanceName}` : ''}`;
  const sentence = String(description ?? '').split(/(?<=[.!?])\s/)[0].replace(/[.\s]+$/, '');
  const plain = String(name).replaceAll('_', ' ');
  const line = (text) => `${text.length > 110 ? `${text.slice(0, 109)}…` : text}${suffix}`;
  // Les descriptions d'outils sont rédigées en français : l'anglais reçoit le nom de l'outil.
  return { title: TITLE, body: { fr: line(sentence || plain), en: line(plain) } };
}
