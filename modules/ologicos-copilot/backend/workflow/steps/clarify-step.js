// Étape « Clarifier » : formulaire posé à l'utilisateur AVANT l'exécution quand la cible est ambiguë ou qu'une information manque.
const T = {
  fr: { title: 'Précisez votre demande', which: (t) => `« ${t} » : laquelle ?`, note: 'Précisions de l\'utilisateur' },
  en: { title: 'Please clarify your request', which: (t) => `“${t}”: which one?`, note: 'Clarification from the user' },
};
const MAX_FIELDS = 4;

/** → { form, labels } ou null si rien n'est à demander. */
export function clarifyForm(intent, language) {
  const params = intent?.clarify;
  // Une lecture s'exécute sans détail (et peut viser toutes les correspondances) : seules les modifications justifient d'interrompre l'utilisateur.
  if (!params || intent.action !== 'change') return null;
  const t = T[language] ?? T.fr;
  const fields = [];
  if (params.onAmbiguous) {
    for (const [i, a] of intent.targets.ambiguous.entries()) {
      const options = [...new Set(a.candidates.map((c) => `${c.name} (${c.moduleId})`))].slice(0, 20);
      if (options.length >= 2) fields.push({ id: `target${i}`, label: t.which(a.term), type: 'choice', options });
    }
  }
  if (params.onMissing) {
    for (const [i, m] of intent.missing.entries()) fields.push({ id: `missing${i}`, label: m, type: 'text' });
  }
  if (!fields.length) return null;
  const kept = fields.slice(0, MAX_FIELDS);
  return { form: { title: t.title, fields: kept }, labels: Object.fromEntries(kept.map((f) => [f.id, f.label])) };
}

/** Réponses du formulaire → texte ajouté à la demande de l'utilisateur. */
export function clarifyNote(answers, labels, language) {
  const lines = Object.entries(answers ?? {}).map(([k, v]) => `- ${labels[k] ?? k} ${v}`);
  return lines.length ? `\n\n[${(T[language] ?? T.fr).note}]\n${lines.join('\n')}` : '';
}
