import { ext, t, translate, request, serverOrigin, hostPattern, errorText, ApiError } from './lib.js';

const $ = (id) => document.getElementById(id);
const ALL_SITES = { origins: ['https://*/*', 'http://*/*'] };
const say = (text, ok = false) => { const m = $('message'); m.textContent = text; m.hidden = !text; m.className = ok ? 'ok' : 'error'; };

async function refresh() {
  const { server, token, email, capture, idleMinutes } = await ext.storage.local.get(['server', 'token', 'email', 'capture', 'idleMinutes']);
  $('idle').value = String(idleMinutes ?? 15);
  $('pairing').hidden = !!token;
  $('paired').hidden = !token;
  $('server').value = server ?? '';
  $('account').textContent = token ? t('pairedAs', [email ?? '', server ?? '']) : '';
  $('capture').checked = capture === true && await ext.permissions.contains(ALL_SITES);
}

$('pairing').addEventListener('submit', async (event) => {
  event.preventDefault();
  say('');
  const server = serverOrigin($('server').value);
  if (!server) { say(t('error_SERVER_URL')); return; }
  const pin = $('pin').value;
  if (pin !== $('pin-confirm').value) { say(t('error_PIN_MISMATCH')); return; }
  try {
    // Demandé avant toute attente : le navigateur exige un geste de l'utilisateur.
    if (!(await ext.permissions.request({ origins: [hostPattern(server)] }))) throw new ApiError(0, 'PERMISSION');
    const browserName = navigator.userAgent.includes('Firefox') ? 'Firefox' : navigator.userAgent.includes('Edg/') ? 'Edge' : 'Chrome';
    const out = await request(server, 'pair', { method: 'POST', body: { code: $('code').value.trim(), label: browserName, pin } });
    await ext.storage.session.clear();
    await ext.storage.local.set({ server, token: out.token, email: out.user.email });
    $('code').value = $('pin').value = $('pin-confirm').value = '';
    await refresh();
    say(t('pairedOk'), true);
  } catch (e) { say(errorText(e)); }
});

$('idle').addEventListener('change', (event) => void ext.storage.local.set({ idleMinutes: Number(event.target.value) }));

$('capture').addEventListener('change', async (event) => {
  const wanted = event.target.checked;
  const granted = wanted ? await ext.permissions.request(ALL_SITES) : false;
  await ext.storage.local.set({ capture: wanted && granted });
  await refresh();
});

$('forget').addEventListener('click', async () => {
  await ext.storage.local.remove(['token', 'email', 'capture']);
  await ext.storage.session.clear();
  await refresh();
  say(t('forgotten'), true);
});

translate();
void refresh();
