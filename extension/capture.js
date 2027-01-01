// Option « proposer d'enregistrer » seulement : relève l'identifiant au moment d'une connexion. Rien n'est affiché dans la page.
(() => {
  const ext = globalThis.browser ?? globalThis.chrome;
  let last = '';
  const capture = () => {
    const inputs = [...document.querySelectorAll('input')];
    const secrets = inputs.filter((el) => el.type === 'password' && el.value);
    if (!secrets.length) return;
    const secret = secrets.find((el) => el.autocomplete === 'new-password') ?? secrets.at(-1);
    const login = inputs.slice(0, inputs.indexOf(secrets[0])).filter((el) => ['text', 'email', 'tel'].includes(el.type) && el.value).at(-1);
    const seen = `${login?.value ?? ''}\n${secret.value}`;
    if (seen === last) return;
    last = seen;
    ext.runtime.sendMessage({ type: 'captured', username: login?.value ?? '', password: secret.value }).catch(() => {});
  };
  // Seuls les gestes réels de l'utilisateur comptent : une page ne peut pas en fabriquer (`isTrusted`).
  addEventListener('submit', (e) => { if (e.isTrusted) capture(); }, true);
  addEventListener('keydown', (e) => { if (e.isTrusted && e.key === 'Enter') capture(); }, true);
  addEventListener('click', (e) => { if (e.isTrusted && e.target.closest?.('button, input[type=submit], [role=button]')) capture(); }, true);
})();
