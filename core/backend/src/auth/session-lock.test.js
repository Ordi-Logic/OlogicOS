import { test } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { buildServer } from '../server.js';
import { loadConfig } from '../config/env.js';
import { memoryRepos } from '../test-helpers.js';
import { createCrypto } from '../crypto/index.js';
import { hashPassword } from './password.js';
import { isAllowedWhileLocked } from './session-lock.js';

const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent' });
const bearer = (t) => ({ authorization: `Bearer ${t}` });
const cookieOf = (res) => res.cookies.find((c) => c.name === 'ologicos_refresh')?.value;

async function setup() {
  const repos = memoryRepos();
  await repos.users.create({ email: 'admin@example.com', passwordHash: await hashPassword('correct-horse'), role: 'admin' });
  const app = await buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: 'd'.repeat(64) }) });
  const login = async () => {
    const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'admin@example.com', password: 'correct-horse' } });
    return { token: res.json().accessToken, cookie: cookieOf(res) };
  };
  const call = (s, method, url, payload) => app.inject({ method, url, headers: bearer(s.token), ...(payload ? { payload } : {}) });
  const refresh = (s) => app.inject({ method: 'POST', url: '/api/auth/refresh', cookies: { ologicos_refresh: s.cookie } });
  return { app, login, call, refresh };
}

test('règles : liste blanche du kiosque, rien en écran verrouillé', () => {
  assert.equal(isAllowedWhileLocked('kiosk', 'GET', '/api/instances'), true);
  assert.equal(isAllowedWhileLocked('kiosk', 'POST', '/api/instances'), false);
  assert.equal(isAllowedWhileLocked('kiosk', 'GET', '/api/system/users'), false);
  assert.equal(isAllowedWhileLocked('kiosk', 'GET', '/api/modules-catalog'), false);
  assert.equal(isAllowedWhileLocked('screen', 'GET', '/api/instances'), false);
  assert.equal(isAllowedWhileLocked('screen', 'PATCH', '/api/auth/me'), false);
  assert.equal(isAllowedWhileLocked('screen', 'POST', '/api/auth/unlock'), true);
});

test('kiosque : lecture seule, ancien jeton compris, autre session intacte, verrou conservé au refresh', async () => {
  const { app, login, call, refresh } = await setup();
  const a = await login();
  const b = await login();
  assert.equal((await call(a, 'POST', '/api/auth/lock', { mode: 'kiosk' })).statusCode, 200);

  assert.equal((await call(a, 'GET', '/api/desktops')).statusCode, 200);
  assert.equal((await call(a, 'PATCH', '/api/auth/me', { theme: 'ologicos-light' })).statusCode, 423);
  assert.equal((await call(a, 'POST', '/api/auth/logout-all')).statusCode, 423);
  assert.equal((await call(a, 'GET', '/api/system/users')).statusCode, 423);
  assert.equal((await call(a, 'GET', '/api/auth/me')).json().lock, 'kiosk');
  assert.equal((await call(b, 'GET', '/api/system/users')).statusCode, 200);

  const r = await refresh(a);
  assert.equal(r.json().lock, 'kiosk');
  assert.equal((await call({ token: r.json().accessToken }, 'PATCH', '/api/auth/me', { theme: 'ologicos-light' })).statusCode, 423);
  await app.close();
});

test('déverrouillage : mauvais mot de passe refusé, bon mot de passe accepté', async () => {
  const { app, login, call } = await setup();
  const a = await login();
  await call(a, 'POST', '/api/auth/lock', { mode: 'screen' });
  assert.equal((await call(a, 'GET', '/api/desktops')).statusCode, 423);
  assert.equal((await call(a, 'POST', '/api/auth/lock', { mode: 'kiosk' })).statusCode, 423, 'pas d’assouplissement sans mot de passe');
  const bad = await call(a, 'POST', '/api/auth/unlock', { password: 'nope' });
  assert.equal(bad.statusCode, 403);
  assert.equal(bad.json().attemptsLeft, 4);
  assert.equal((await call(a, 'POST', '/api/auth/unlock', { password: 'correct-horse' })).statusCode, 200);
  assert.equal((await call(a, 'GET', '/api/desktops')).statusCode, 200);
  await app.close();
});

test('déverrouillage sans verrou connu du serveur : le mot de passe est tout de même vérifié', async () => {
  const { app, login, call } = await setup();
  const a = await login();
  assert.equal((await call(a, 'POST', '/api/auth/unlock', { password: 'nope' })).statusCode, 403);
  assert.equal((await call(a, 'POST', '/api/auth/unlock', { password: 'correct-horse' })).statusCode, 200);
  assert.equal((await call(a, 'GET', '/api/desktops')).statusCode, 200);
  await app.close();
});

test('cinq échecs : session révoquée, le jeton reste bloqué', async () => {
  const { app, login, call, refresh } = await setup();
  const a = await login();
  await call(a, 'POST', '/api/auth/lock', { mode: 'screen' });
  let res;
  for (let i = 0; i < 5; i++) res = await call(a, 'POST', '/api/auth/unlock', { password: 'nope' });
  assert.equal(res.statusCode, 401);
  assert.equal((await refresh(a)).statusCode, 401);
  assert.equal((await call(a, 'GET', '/api/desktops')).statusCode, 423);
  await app.close();
});

test('déconnexion d’une session verrouillée : le jeton d’accès déjà émis reste bloqué', async () => {
  const { app, login, call } = await setup();
  const a = await login();
  await call(a, 'POST', '/api/auth/lock', { mode: 'screen' });
  await app.inject({ method: 'POST', url: '/api/auth/logout', cookies: { ologicos_refresh: a.cookie } });
  assert.equal((await call(a, 'GET', '/api/desktops')).statusCode, 423);
  await app.close();
});

test('socket : module-message refusé tant que la session est verrouillée', async () => {
  const { app, login, call } = await setup();
  const url = await app.listen({ host: '127.0.0.1', port: 0 }).then(() => `http://127.0.0.1:${app.server.address().port}`);
  const a = await login();
  const sock = connect(url, { auth: { token: a.token }, transports: ['websocket'], reconnection: false });
  await new Promise((res) => sock.once('connect', res));
  const send = () => new Promise((res) => sock.emit('module-message', { moduleId: 'x', type: 'y' }, res));
  const locked = new Promise((res) => sock.once('session:lock', res));
  await call(a, 'POST', '/api/auth/lock', { mode: 'kiosk' });
  assert.deepEqual(await locked, { mode: 'kiosk' });
  assert.equal((await send()).error, 'locked');
  await call(a, 'POST', '/api/auth/unlock', { password: 'correct-horse' });
  assert.equal((await send()).error, 'unknown_message');
  sock.close();
  await app.close();
});
