// Fonctions injectées dans la page active (`scripting.executeScript`) : chacune doit se suffire à elle-même.

/** Remplit le formulaire. `origin` est revérifiée dans la page : elle a pu changer depuis l'ouverture de la popup. */
export function fillPage(origin, { username, password, totp }) {
  if (location.origin !== origin) return { filled: [] };
  const visible = (el) => !el.disabled && !el.readOnly && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const inputs = [...document.querySelectorAll('input')].filter(visible);
  const put = (el, value) => {
    el.focus();
    // Passe par le mutateur natif pour que les applications (React, Vue…) voient la saisie.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const filled = [];
  const textual = (el) => ['text', 'email', 'tel', ''].includes(el.getAttribute('type') ?? '');
  const secret = inputs.find((el) => el.type === 'password' && el.autocomplete !== 'new-password') ?? inputs.find((el) => el.type === 'password');
  const named = (el) => /user|login|mail|ident/i.test(`${el.name} ${el.id} ${el.autocomplete}`);
  const before = secret ? inputs.slice(0, inputs.indexOf(secret)).filter(textual) : [];
  const login = inputs.find((el) => el.autocomplete === 'username') ?? before.at(-1) ?? inputs.find((el) => textual(el) && named(el));
  if (username && login) { put(login, username); filled.push('username'); }
  if (password && secret) { put(secret, password); filled.push('password'); }
  if (totp) {
    const code = inputs.find((el) => el !== login && el.type !== 'password' && (el.autocomplete === 'one-time-code' || /otp|totp|2fa|mfa|verification/i.test(`${el.name} ${el.id}`)));
    if (code) { put(code, totp); filled.push('totp'); }
  }
  return { filled };
}

/** Place un mot de passe généré dans les champs « nouveau mot de passe » (ou tous les champs mot de passe vides). */
export function fillNewPassword(origin, password) {
  if (location.origin !== origin) return 0;
  const all = [...document.querySelectorAll('input[type=password]')].filter((el) => !el.disabled && !el.readOnly && el.getClientRects().length > 0);
  const marked = all.filter((el) => el.autocomplete === 'new-password');
  const targets = marked.length ? marked : all.filter((el) => !el.value);
  for (const el of targets) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, password);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  return targets.length;
}

/** Ce que l'utilisateur a saisi, pour « Enregistrer ». */
export function readPage(origin) {
  if (location.origin !== origin) return null;
  const inputs = [...document.querySelectorAll('input')].filter((el) => el.getClientRects().length > 0);
  const secrets = inputs.filter((el) => el.type === 'password' && el.value);
  const secret = secrets.find((el) => el.autocomplete === 'new-password') ?? secrets.at(-1);
  const end = secret ? inputs.indexOf(secrets[0]) : inputs.length;
  const login = inputs.slice(0, end).filter((el) => ['text', 'email', 'tel'].includes(el.type) && el.value).at(-1);
  return { username: login?.value ?? '', password: secret?.value ?? '' };
}
