import { shq, DeployError } from '../deploy-common.js';

export const VAR = /\{\{\s*(param|secret|ssh)\.([A-Za-z][A-Za-z0-9]*)\s*\}\}|\{\{\s*(host|name)\s*\}\}/g;

/**
 * Remplace les gabarits ; un gabarit seul garde son type (nombre, booléen). Variable inconnue = recette invalide.
 * `quote` : chaque valeur est citée (`true` = shell, ou une fonction, ex. littéral PowerShell).
 */
export function render(tpl, vars, { quote = false } = {}) {
  if (typeof tpl !== 'string') return tpl;
  const cite = quote === true ? shq : quote;
  const lookup = (kind, key, bare) => {
    const v = bare ? vars[bare] : vars[kind]?.[key];
    if (v === undefined || v === null) { if (kind === 'ssh') return ''; throw new DeployError('RECIPE_INVALID', 500); }
    return cite ? cite(String(v)) : v;
  };
  const whole = new RegExp(`^(?:${VAR.source})$`).exec(tpl);
  if (whole) return lookup(whole[1], whole[2], whole[3]);
  return tpl.replace(VAR, (_m, kind, key, bare) => String(lookup(kind, key, bare)));
}

/** Rend récursivement les gabarits d'un objet JSON (corps de requête de `postDeploy`). */
export const renderDeep = (v, vars) => (typeof v === 'string' ? render(v, vars) : Array.isArray(v) ? v.map((x) => renderDeep(x, vars)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, renderDeep(x, vars)])) : v);

/** Valeurs d'exemple d'une recette (vérification et aperçu de l'éditeur) ; `secret(clé)` fournit le texte affiché pour un secret. */
export function sampleVars(recipe, secret = () => 'Exemple12345') {
  const sample = (p, i) => p.default ?? { number: p.min ?? 20000 + i, boolean: true, select: p.options?.[0] ?? 'x' }[p.type] ?? 'x';
  return {
    param: Object.fromEntries((recipe.params ?? []).map((p, i) => [p.key, sample(p, i)])),
    secret: Object.fromEntries((recipe.generated ?? []).map((g) => [g.key, secret(g.key)])),
    host: '192.0.2.10', name: 'exemple',
    ssh: { host: '192.0.2.10', port: 22, username: 'root', password: secret('ssh'), privateKey: secret('ssh'), passphrase: secret('ssh'), hostKeySha256: '', authType: 'password' },
  };
}
