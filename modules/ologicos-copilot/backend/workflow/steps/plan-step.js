// Étape « Planifier » : les sous-tâches proposées par le routeur sont affichées, puis validées avant la première modification.
const T = {
  fr: { title: 'Valider le plan avant toute modification ?', go: 'Continuer', stop: 'Annuler', note: 'Plan à suivre, dans l\'ordre (liste déjà affichée à l\'utilisateur)' },
  en: { title: 'Approve the plan before any change?', go: 'Continue', stop: 'Cancel', note: 'Plan to follow, in order (checklist already shown to the user)' },
};

export function planOf(intent, language) {
  const params = intent?.plan;
  if (!params || intent.action !== 'change' || intent.subtasks.length < params.minSteps) return null;
  const t = T[language] ?? T.fr;
  const numbered = intent.subtasks.map((s, i) => `${i + 1}. ${s}`);
  return {
    tasks: intent.subtasks.map((label) => ({ label, status: 'pending' })),
    note: `\n\n[${t.note}]\n${numbered.join('\n')}`,
    form: { title: t.title, fields: [{ id: 'go', label: numbered.join(' · ').slice(0, 300), type: 'choice', options: [t.go, t.stop] }] },
    go: t.go,
  };
}
