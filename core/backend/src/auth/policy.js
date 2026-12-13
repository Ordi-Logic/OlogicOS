export const DEFAULT_PASSWORD_POLICY = Object.freeze({ minLength: 8, requireMixedCase: false, requireDigit: false, requireSymbol: false });

/** Retourne la liste des règles non respectées (codes stables, traduits côté UI) ; vide = OK. */
export function checkPassword(pw, policy = DEFAULT_PASSWORD_POLICY) {
  const p = { ...DEFAULT_PASSWORD_POLICY, ...policy };
  const bad = [];
  if (typeof pw !== 'string' || pw.length < p.minLength) bad.push('min_length');
  if (p.requireMixedCase && !(/[a-z]/.test(pw) && /[A-Z]/.test(pw))) bad.push('mixed_case');
  if (p.requireDigit && !/\d/.test(pw)) bad.push('digit');
  if (p.requireSymbol && !/[^A-Za-z0-9]/.test(pw)) bad.push('symbol');
  return bad;
}
