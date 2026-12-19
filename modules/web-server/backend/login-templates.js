/**
 * Pages de connexion d'un site (mode d'authentification « formulaire »). Aucune E/S : gabarits HTML autonomes (CSS en ligne,
 * ni JavaScript ni ressource externe) + moteur de variables minimal. Toutes les valeurs sont échappées en HTML ; il n'y a ni
 * `eval`, ni expression, ni boucle : `{{nom}}` est remplacé par du texte, rien d'autre.
 */

export const TEMPLATE_IDS = ['minimal', 'card', 'split', 'dark'];
export const MAX_CUSTOM_BYTES = 256 * 1024;
export const LOGIN_PATH = '/_ologicos/login';
export const LOGOUT_PATH = '/_ologicos/logout';
export const SSO_PATH = '/_ologicos/sso';
export const SSO_CALLBACK_PATH = '/_ologicos/sso/callback';

/** Variables reconnues (aussi documentées dans la page perso téléchargée). */
export const VARIABLES = ['ssoUrl', 'label.sso', 'label.or', 'lang', 'title', 'message', 'error', 'action', 'next', 'csrf', 'realm', 'label.username', 'label.password', 'label.submit'];

export const LABELS = {
  // (libellés complétés ci-dessous : sso / or / erreurs SSO)
  fr: { sso: 'Se connecter avec OlogicOS', or: 'ou', ssoDenied: "Ce compte n'est pas autorisé sur ce site.", ssoFailed: 'Connexion au portail impossible. Réessayez.', username: 'Identifiant', password: 'Mot de passe', submit: 'Se connecter', error: 'Identifiant ou mot de passe incorrect.', blocked: 'Trop de tentatives. Réessayez plus tard.', csrf: 'Session expirée, veuillez réessayer.', title: 'Connexion' },
  en: { sso: 'Sign in with OlogicOS', or: 'or', ssoDenied: 'This account is not allowed on this site.', ssoFailed: 'Portal sign-in failed. Please try again.', username: 'Username', password: 'Password', submit: 'Sign in', error: 'Incorrect username or password.', blocked: 'Too many attempts. Try again later.', csrf: 'Session expired, please try again.', title: 'Sign in' },
};

export const esc = (s) => String(s ?? '').replace(/[&<>"'`]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' })[c]);

/**
 * Substitution `{{variable}}` (espaces tolérés). Variable inconnue → chaîne vide.
 * Blocs conditionnels (sans imbrication) : `{{#local}}…{{/local}}`, `{{#sso}}…{{/sso}}`, `{{#both}}…{{/both}}` — affichés si la variable est non vide.
 */
export function renderTemplate(html, vars) {
  return String(html)
    .replace(/\{\{#(local|sso|both)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (_m, k, body) => (vars[k] ? body : '')).replace(/\{\{\s*([A-Za-z.]{1,32})\s*\}\}/g, (_m, k) => esc(vars[k] ?? ''));
}

const FORM = `{{#local}}<form method="post" action="{{action}}" autocomplete="on">
      <input type="hidden" name="csrf" value="{{csrf}}">
      <input type="hidden" name="next" value="{{next}}">
      <label>{{label.username}}<input name="username" type="text" autocomplete="username" required autofocus maxlength="128"></label>
      <label>{{label.password}}<input name="password" type="password" autocomplete="current-password" required maxlength="512"></label>
      <button type="submit">{{label.submit}}</button>
    </form>{{/local}}
    {{#both}}<p class="or">{{label.or}}</p>{{/both}}
    {{#sso}}<a class="sso" href="{{ssoUrl}}">{{label.sso}}</a>{{/sso}}`;
const HEAD = '<!doctype html>\n<html lang="{{lang}}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>{{title}}</title>';
const HEADING = '<h1>{{title}}</h1>\n    <p class="msg">{{message}}</p>\n    <p class="err" role="alert">{{error}}</p>';
// Un message vide ne doit rien afficher (le paragraphe vide est masqué en CSS).
const BASE_CSS = 'html,body{margin:0;height:100%}body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;display:flex;align-items:center;justify-content:center}'
  + 'form{display:flex;flex-direction:column;gap:.9rem}label{display:flex;flex-direction:column;gap:.3rem;font-size:.9rem}'
  + 'input[type=text],input[type=password]{padding:.6rem .7rem;font-size:1rem;border-radius:.4rem;border:1px solid var(--bd);background:var(--in);color:inherit}'
  + 'input:focus{outline:2px solid var(--ac);outline-offset:1px}button{padding:.65rem;font-size:1rem;border:0;border-radius:.4rem;background:var(--ac);color:var(--ac-fg);cursor:pointer}'
  + 'a.sso{display:block;text-align:center;text-decoration:none;padding:.65rem;font-size:1rem;border-radius:.4rem;border:1px solid var(--ac);color:var(--ac)}.or{text-align:center;margin:.9rem 0;opacity:.6;font-size:.85rem}h1{font-size:1.4rem;margin:0 0 .4rem}.msg{margin:0 0 1rem;opacity:.75}.msg:empty,.err:empty{display:none}.err{margin:0 0 1rem;color:var(--er)}';

const LIGHT = '--bg:hsl(220 20% 97%);--fg:hsl(220 25% 15%);--bd:hsl(220 15% 78%);--in:hsl(0 0% 100%);--ac:hsl(215 80% 45%);--ac-fg:hsl(0 0% 100%);--er:hsl(0 70% 42%)';
const DARK = '--bg:hsl(222 24% 11%);--fg:hsl(220 20% 92%);--bd:hsl(222 15% 30%);--in:hsl(222 24% 16%);--ac:hsl(190 75% 50%);--ac-fg:hsl(222 30% 10%);--er:hsl(5 85% 68%)';

const page = (css, body) => `${HEAD}<style>${BASE_CSS}${css}</style></head><body>\n  ${body}\n</body></html>\n`;

const BUILTIN = {
  minimal: page(
    `:root{${LIGHT}}@media (prefers-color-scheme:dark){:root{${DARK}}}body{background:var(--bg);color:var(--fg)}main{width:min(22rem,90vw)}`,
    `<main>\n    ${HEADING}\n    ${FORM}\n  </main>`,
  ),
  card: page(
    `:root{${LIGHT}}@media (prefers-color-scheme:dark){:root{${DARK}}}body{background:linear-gradient(135deg,var(--bg),var(--in))}main{width:min(24rem,90vw);box-sizing:border-box;padding:2rem;border:1px solid var(--bd);border-radius:.9rem;background:var(--in);color:var(--fg);box-shadow:0 .6rem 2rem hsl(0 0% 0% / .18)}`,
    `<main>\n    ${HEADING}\n    ${FORM}\n  </main>`,
  ),
  split: page(
    `:root{${LIGHT}}@media (prefers-color-scheme:dark){:root{${DARK}}}body{display:grid;grid-template-columns:1fr 1fr;background:var(--bg);color:var(--fg)}aside{height:100%;display:flex;align-items:center;justify-content:center;padding:2rem;box-sizing:border-box;background:var(--ac);color:var(--ac-fg)}aside h1{font-size:2rem}aside p{margin:0;opacity:.85}main{width:min(22rem,86%);margin:auto}@media (max-width:700px){body{grid-template-columns:1fr}aside{display:none}}`,
    '<aside><div><h1>{{title}}</h1><p>{{message}}</p></div></aside>\n  <main>\n    <p class="err" role="alert">{{error}}</p>\n    ' + FORM + '\n  </main>',
  ),
  dark: page(
    `:root{${DARK}}body{background:radial-gradient(circle at 50% 0%,var(--in),var(--bg));color:var(--fg)}main{width:min(22rem,90vw);box-sizing:border-box;padding:2rem;border:1px solid var(--ac);border-radius:.5rem;box-shadow:0 0 1.5rem hsl(190 75% 50% / .25)}h1{letter-spacing:.06em;text-transform:uppercase;font-size:1.15rem}`,
    `<main>\n    ${HEADING}\n    ${FORM}\n  </main>`,
  ),
};

export const templateSource = (id) => BUILTIN[id] ?? null;
export const listTemplates = () => TEMPLATE_IDS.map((id) => ({ id }));

/** Gabarit téléchargeable : le modèle commenté des variables disponibles (point de départ d'une page personnalisée). */
export function downloadableTemplate(id) {
  const src = BUILTIN[id];
  if (!src) return null;
  const doc = `<!--\n  Page de connexion OlogicOS Web Server / Web Server login page\n  Variables : ${VARIABLES.map((v) => `{{${v}}}`).join(' ')}\n  Obligatoire / Required : <form method="post" action="{{action}}"> + champs/fields csrf, username, password (next facultatif/optional).\n  Sans JavaScript ni ressource externe (CSP stricte) : images en data:, styles en ligne.\n  No JavaScript or external resource (strict CSP): data: images, inline styles.\n-->\n`;
  return src.replace('<!doctype html>\n', `<!doctype html>\n${doc}`);
}

/** Vérifie une page personnalisée. Retourne un code générique ou `null` si elle est utilisable. */
export function validateCustomHtml(html, { local = true, sso = false } = {}) {
  if (!html) return null;
  if (typeof html !== 'string') return 'LOGIN_HTML_INVALID';
  if (Buffer.byteLength(html) > MAX_CUSTOM_BYTES) return 'LOGIN_HTML_TOO_LARGE';
  if (html.includes('\u0000')) return 'LOGIN_HTML_INVALID';
  if (sso && !/\{\{\s*ssoUrl\s*\}\}/.test(html)) return 'LOGIN_HTML_INVALID';
  if (!local) return null;
  const form = /<form\b[^>]*\bmethod\s*=\s*["']?post["']?[^>]*>/i.test(html) && /\{\{\s*action\s*\}\}/.test(html);
  const fields = ['username', 'password', 'csrf'].every((n) => new RegExp(`name\\s*=\\s*["']?${n}["']?`, 'i').test(html));
  return form && fields && /\{\{\s*csrf\s*\}\}/.test(html) ? null : 'LOGIN_HTML_INVALID';
}

/** Valeurs de gabarit pour une page de connexion. `error` ∈ '' | 'AUTH' | 'BLOCKED' | 'CSRF'. */
export function loginVars({ cfg, lang, next = '/', csrf = '', error = '' }) {
  const L = LABELS[lang] ?? LABELS.en;
  return {
    lang, title: cfg.loginTitle || cfg.authRealm || L.title, message: cfg.loginMessage ?? '',
    error: error === 'AUTH' ? L.error : error === 'BLOCKED' ? L.blocked : error === 'CSRF' ? L.csrf : error === 'SSO_DENIED' ? L.ssoDenied : error === 'SSO_FAILED' ? L.ssoFailed : '',
    action: LOGIN_PATH, next, csrf, realm: cfg.authRealm,
    local: cfg.loginLocal ? '1' : '', sso: cfg.authSso ? '1' : '', both: cfg.loginLocal && cfg.authSso ? '1' : '',
    ssoUrl: `${SSO_PATH}${next && next !== '/' ? `?next=${encodeURIComponent(next)}` : ''}`,
    'label.sso': L.sso, 'label.or': L.or,
    'label.username': L.username, 'label.password': L.password, 'label.submit': L.submit,
  };
}

/** Page rendue (personnalisée si fournie et valide, sinon le modèle choisi). */
export function renderLoginPage(cfg, vars) {
  const custom = cfg.loginCustomHtml && !validateCustomHtml(cfg.loginCustomHtml) ? cfg.loginCustomHtml : null;
  return renderTemplate(custom ?? BUILTIN[cfg.loginTemplate] ?? BUILTIN.minimal, vars);
}

/** Valeur de démonstration pour l'aperçu de l'interface d'administration. */
export function previewPage(cfg, lang = 'fr') {
  return renderLoginPage(cfg, loginVars({ cfg, lang, next: '/', csrf: 'preview' }));
}

/** En-têtes de la page de connexion : aucune ressource ni script externe, jamais mise en cache, pas d'incrustation. */
export const LOGIN_HEADERS = {
  'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};
