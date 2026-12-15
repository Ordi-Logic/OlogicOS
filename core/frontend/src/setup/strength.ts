/** Robustesse d'un mot de passe, 0 (très faible) à 4 (très fort) : longueur + diversité des classes, pénalise les répétitions. */
export function passwordStrength(pw: string): 0 | 1 | 2 | 3 | 4 {
  if (!pw) return 0;
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
  let score = 0;
  if (pw.length >= 8) score++;
  if (pw.length >= 12) score++;
  if (classes >= 3) score++;
  if (pw.length >= 16 && classes >= 3) score++;
  if (new Set(pw).size <= 3) score = 0;
  return Math.min(score, 4) as 0 | 1 | 2 | 3 | 4;
}
