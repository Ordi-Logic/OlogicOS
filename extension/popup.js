import { ext, t, translate, request, pageOrigin, errorText, lock, ApiError } from './lib.js';
import { fillPage, fillNewPassword, readPage } from './page.js';

const $ = (id) => document.getElementById(id);
let config = {}; let tab = null; let origin = null; let matches = [];

const say = (text, ok = false) => { const m = $('message'); m.textContent = text; m.hidden = !text; m.className = ok ? 'ok' : 'error'; };
const show = (id) => { for (const s of ['unpaired', 'unlock', 'main']) $(s).hidden = s !== id; $('lock').hidden = id !== 'main'; };

/** Rien du coffre ne reste affiché une fois verrouillé. */
function showLocked() {
  $('entries').replaceChildren();
  $('save').reset();
  $('save').hidden = true;
  show('unlock');
  $('pin').focus();
}

async function api(path, options) {
  const { unlockKey } = await ext.storage.session.get('unlockKey');
  try { return await request(config.server, path, { ...options, token: config.token, unlockKey }); } catch (e) {
    if (e.status === 401) {
      await ext.storage.local.remove(['token']);
      await ext.storage.session.clear();
      show('unpaired');
    }
    if (e.code === 'EXTENSION_LOCKED') { await ext.storage.session.remove('unlockKey'); showLocked(); }
    throw e;
  }
}

/** Exécute une action et affiche son échec. */
const run = (fn) => async (event) => {
  event?.preventDefault();
  say('');
  try { await fn(event); } catch (e) { say(errorText(e)); }
};

/** La page doit être restée celle pour laquelle on agit. */
async function inPage(func, ...args) {
  const now = await ext.tabs.get(tab.id);
  if (pageOrigin(now.url) !== origin) throw new ApiError(0, 'PAGE_CHANGED');
  const [res] = await ext.scripting.executeScript({ target: { tabId: tab.id }, func, args: [origin, ...args] });
  return res?.result;
}

const copy = async (text) => { await navigator.clipboard.writeText(text); say(t('copied'), true); };

function button(label, action, primary = false) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  if (primary) b.className = 'primary';
  b.addEventListener('click', run(action));
  return b;
}

function render(entries, searching) {
  $('entries').replaceChildren(...entries.map((entry) => {
    const li = document.createElement('li');
    const title = document.createElement('div');
    title.textContent = entry.label;
    const sub = document.createElement('small');
    sub.textContent = entry.username ?? '';
    const row = document.createElement('div');
    row.className = 'row';
    const onSite = matches.some((m) => m.id === entry.id);
    const secret = () => api(onSite ? 'fill' : 'reveal', { method: 'POST', body: onSite ? { id: entry.id, origin } : { id: entry.id } });
    if (onSite) {
      row.append(button(t('fill'), async () => {
        const values = await secret();
        await ext.storage.session.set({ lastFill: { origin, password: values.password } });
        const { filled } = (await inPage(fillPage, values)) ?? { filled: [] };
        if (!filled.length) { say(t('nothingFilled')); return; }
        // Code à usage unique demandé à l'étape suivante : prêt à coller.
        if (values.totp && !filled.includes('totp')) { await copy(values.totp); say(t('totpCopied'), true); return; }
        window.close();
      }, true));
    }
    if (entry.username) row.append(button(t('copyUsername'), () => copy(entry.username)));
    if (entry.type === 'username_password') row.append(button(t('copyPassword'), async () => copy((await secret()).password)));
    if (entry.hasTotp) row.append(button(t('copyTotp'), async () => copy((await secret()).totp)));
    if (searching && !onSite && origin && entry.canEdit && entry.type === 'username_password') {
      row.append(button(t('linkSite'), async () => {
        await api(`credentials/${encodeURIComponent(entry.id)}`, { method: 'PUT', body: { origin, addUrl: true } });
        await load();
      }));
    }
    li.append(title, sub, row);
    return li;
  }));
  if (!entries.length) {
    const li = document.createElement('li');
    li.textContent = t(searching ? 'noResult' : 'noMatch');
    $('entries').append(li);
  }
}

async function load() {
  matches = origin ? await api(`matches?origin=${encodeURIComponent(origin)}`) : [];
  $('search').value = '';
  render(matches, false);
}

function openSave({ username = '', password = '' } = {}) {
  $('save').hidden = false;
  $('save-username').value = username;
  $('save-password').value = password;
  updateChoice();
}
/** « Mettre à jour » seulement pour une entrée de ce site, de même utilisateur et modifiable. */
const updatable = () => matches.find((m) => m.canEdit && m.type === 'username_password' && m.username === $('save-username').value);
const updateChoice = () => { $('save-update').hidden = !updatable(); };

async function saved() {
  await ext.storage.session.remove('pending');
  $('save').hidden = true;
  await load();
  say(t('saved'), true);
}

async function start() {
  translate();
  await ext.action.setBadgeText({ text: '' });
  config = await ext.storage.local.get(['server', 'token', 'idleMinutes']);
  if (!config.server || !config.token) { show('unpaired'); return; }
  [tab] = await ext.tabs.query({ active: true, currentWindow: true });
  origin = pageOrigin(tab?.url);
  $('save-open').disabled = $('generate').disabled = !origin;
  const status = await api('status');
  const { version } = ext.runtime.getManifest();
  $('outdated').textContent = t('outdated', status.version ?? '');
  $('outdated').hidden = !status.version || status.version === version;
  $('totp').hidden = !status.needsTotp;
  if (status.locked) { showLocked(); return; }
  show('main');
  await load();
  const { pending } = await ext.storage.session.get('pending');
  if (pending && pending.until > Date.now() && pending.origin === origin) openSave(pending);
}

const openOptions = () => { void ext.runtime.openOptionsPage(); window.close(); };
$('settings').addEventListener('click', openOptions);
$('pair').addEventListener('click', openOptions);
$('lock').addEventListener('click', run(async () => { await lock(); window.close(); }));
$('unlock').addEventListener('submit', run(async () => {
  const totpCode = $('totp').value.trim();
  const body = { pin: $('pin').value, idleMinutes: Number(config.idleMinutes) || 15, ...(totpCode ? { totpCode } : {}) };
  $('pin').value = $('totp').value = '';
  const { unlockKey } = await api('unlock', { method: 'POST', body });
  await ext.storage.session.set({ unlockKey });
  await start();
}));
let typing = null;
$('search').addEventListener('input', () => {
  clearTimeout(typing);
  typing = setTimeout(run(async () => {
    const q = $('search').value.trim();
    if (!q) { render(matches, false); return; }
    render(await api(`search?q=${encodeURIComponent(q)}`), true);
  }), 200);
});
$('save-open').addEventListener('click', run(async () => openSave((await inPage(readPage)) ?? {})));
$('generate').addEventListener('click', run(async () => {
  const { password } = await api('generate', { method: 'POST', body: {} });
  const read = (await inPage(readPage)) ?? {};
  await inPage(fillNewPassword, password);
  openSave({ username: read.username, password });
}));
$('save-username').addEventListener('input', updateChoice);
$('save-show').addEventListener('change', (e) => { $('save-password').type = e.target.checked ? 'text' : 'password'; });
$('save').addEventListener('submit', run(async () => {
  const username = $('save-username').value.trim(); const password = $('save-password').value;
  if (!username || !password) { say(t('incomplete')); return; }
  await api('credentials', { method: 'POST', body: { origin, username, password } });
  await saved();
}));
$('save-update').addEventListener('click', run(async () => {
  const entry = updatable(); const password = $('save-password').value;
  if (!entry || !password) { say(t('incomplete')); return; }
  await api(`credentials/${encodeURIComponent(entry.id)}`, { method: 'PUT', body: { origin, password } });
  await saved();
}));

void run(start)();
