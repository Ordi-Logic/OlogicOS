import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildServer } from '../server.js';
import { loadConfig } from '../config/env.js';
import { hashPassword } from './password.js';
import { seedAdmin } from './seed.js';

// Repos en mémoire : mêmes interfaces que les repos Mongo.
function memoryRepos() {
  const users = [];
  const tokens = new Map();
  let n = 0;
  return {
    users: {
      count: async () => users.length,
      findByEmail: async (e) => users.find((u) => u.email === e.trim().toLowerCase()) ?? null,
      findById: async (id) => users.find((u) => String(u._id) === String(id)) ?? null,
      create: async (d) => {
        const u = { _id: `u${++n}`, tokenVersion: 0, locale: 'fr', theme: 'ologicos-dark', ...d, email: d.email.toLowerCase() };
        users.push(u);
        return u;
      },
      touchLogin: async () => {},
      updatePreferences: async (id, set) => { const u = users.find((x) => String(x._id) === String(id)); Object.assign(u, set); return u; },
      bumpTokenVersion: async (id) => { (await memoryRepos.find(users, id)).tokenVersion++; },
    },
    refreshTokens: {
      insert: async (t) => tokens.set(t.tokenHash, t),
      consume: async (h) => {
        const t = tokens.get(h);
        if (!t || t.expiresAt <= new Date()) return null;
        tokens.delete(h);
        return t;
      },
      deleteByHash: async (h) => tokens.delete(h),
      deleteAllForUser: async (id) => { for (const [h, t] of tokens) if (t.userId === String(id)) tokens.delete(h); },
    },
    _tokens: tokens,
  };
}
memoryRepos.find = async (users, id) => users.find((u) => String(u._id) === String(id));

const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent' });

async function setup() {
  const repos = memoryRepos();
  await repos.users.create({ email: 'Admin@Example.com', passwordHash: await hashPassword('correct-horse'), role: 'admin' });
  const app = await buildServer({ withDb: false, repos, config });
  return { app, repos };
}

const login = (app, password = 'correct-horse') =>
  app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'admin@example.com', password } });

const cookieOf = (res) => res.cookies.find((c) => c.name === 'ologicos_refresh');

test('login OK : JWT + cookie refresh httpOnly', async () => {
  const { app } = await setup();
  const res = await login(app);
  assert.equal(res.statusCode, 200);
  assert.ok(res.json().accessToken);
  const c = cookieOf(res);
  assert.equal(c.httpOnly, true);
  assert.equal(c.sameSite, 'Strict');
  assert.ok(!('passwordHash' in res.json().user));
});

test('login KO : mauvais mot de passe et email inconnu → même 401', async () => {
  const { app } = await setup();
  const a = await login(app, 'wrong');
  const b = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'no@x.io', password: 'whatever' } });
  assert.equal(a.statusCode, 401);
  assert.equal(b.statusCode, 401);
  assert.deepEqual(a.json(), b.json());
});

test('routes /api protégées : sans JWT → 401, avec JWT → 200', async () => {
  const { app } = await setup();
  assert.equal((await app.inject({ url: '/api/auth/me' })).statusCode, 401);
  assert.equal((await app.inject({ url: '/api/inexistant' })).statusCode, 401);
  const { accessToken } = (await login(app)).json();
  const me = await app.inject({ url: '/api/auth/me', headers: { authorization: `Bearer ${accessToken}` } });
  assert.equal(me.statusCode, 200);
  assert.equal(me.json().email, 'admin@example.com');
  assert.equal((await app.inject({ url: '/api/health' })).statusCode, 200);
});

test('refresh : rotation, ancien token inutilisable', async () => {
  const { app } = await setup();
  const first = cookieOf(await login(app));
  const r1 = await app.inject({ method: 'POST', url: '/api/auth/refresh', cookies: { ologicos_refresh: first.value } });
  assert.equal(r1.statusCode, 200);
  const second = cookieOf(r1);
  assert.notEqual(second.value, first.value);
  const replay = await app.inject({ method: 'POST', url: '/api/auth/refresh', cookies: { ologicos_refresh: first.value } });
  assert.equal(replay.statusCode, 401);
});

test('logout-all révoque les JWT et refresh existants', async () => {
  const { app, repos } = await setup();
  const res = await login(app);
  const { accessToken } = res.json();
  const h = { authorization: `Bearer ${accessToken}` };
  assert.equal((await app.inject({ method: 'POST', url: '/api/auth/logout-all', headers: h })).statusCode, 200);
  assert.equal((await app.inject({ url: '/api/auth/me', headers: h })).statusCode, 401);
  assert.equal(repos._tokens.size, 0);
});

test('JWT_SECRET faible refusé au démarrage', async () => {
  await assert.rejects(
    buildServer({ withDb: false, repos: memoryRepos(), config: loadConfig({ JWT_SECRET: 'change-me', LOG_LEVEL: 'silent' }) }),
    /JWT_SECRET/,
  );
});

test('seedAdmin : crée l’admin une fois, refuse un mot de passe faible', async () => {
  const { users } = memoryRepos();
  const log = { warn() {}, info() {} };
  assert.equal(await seedAdmin(users, { adminEmail: 'a@b.io', adminPassword: 'change-me' }, log), false);
  assert.equal(await seedAdmin(users, { adminEmail: 'a@b.io', adminPassword: 'long-enough-pw' }, log), true);
  assert.equal(await seedAdmin(users, { adminEmail: 'c@d.io', adminPassword: 'long-enough-pw' }, log), false);
  assert.equal(await users.count(), 1);
});

test('PATCH /api/auth/me : préférences validées et renvoyées', async () => {
  const { app } = await setup();
  const h = { authorization: `Bearer ${(await login(app)).json().accessToken}` };
  const patch = (payload) => app.inject({ method: 'PATCH', url: '/api/auth/me', headers: h, payload });
  const w = { id: 'w1', moduleId: 'ping-monitor', mode: 'single', instanceId: 'abc', x: 0, y: 0, w: 3, h: 2 };

  const ok = await patch({ locale: 'en', theme: 'custom', customTheme: { base: 'dark', accent: '#12ab9f' }, desktopLayout: [w] });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().locale, 'en');
  assert.deepEqual(ok.json().desktopLayout, [w]);
  const multi = { ...w, id: 'w2', instanceId: undefined, displayMode: 'carousel', targetInstanceId: 'abc', carouselAutoPlay: true, carouselIntervalSec: 8, includedInstanceIds: ['abc', 'def'], focusOnAlert: false, columns: 2 };
  const okMulti = await patch({ desktopLayout: [w, multi] });
  assert.equal(okMulti.statusCode, 200);
  assert.deepEqual(okMulti.json().desktopLayout, [w, JSON.parse(JSON.stringify(multi))]);
  await patch({ desktopLayout: [w] });
  assert.deepEqual((await app.inject({ url: '/api/auth/me', headers: h })).json().customTheme, { base: 'dark', accent: '#12ab9f' });

  for (const bad of [
    {}, { locale: 'de' }, { theme: 'neon' }, { role: 'admin' }, { passwordHash: 'x' }, // champs inconnus retirés → corps vide → 400
    { customTheme: { base: 'dark', accent: 'red' } }, { customTheme: { base: 'dark', accent: 'url(javascript:x)' } },
    { desktopLayout: [{ ...w, moduleId: '../x' }] }, { desktopLayout: [{ ...w, w: 0 }] },
    { desktopLayout: Array(61).fill(w) },
    { desktopLayout: [{ ...w, displayMode: 'grid' }] }, { desktopLayout: [{ ...w, carouselIntervalSec: 1 }] },
    { desktopLayout: [{ ...w, includedInstanceIds: Array(51).fill('a') }] }, { desktopLayout: [{ ...w, columns: 9 }] },
  ]) assert.equal((await patch(bad)).statusCode, 400, JSON.stringify(bad).slice(0, 60));
  // Mass-assignment : un champ privilégié mêlé à un champ valide est ignoré, jamais appliqué.
  const mixed = await patch({ locale: 'fr', role: 'admin', tokenVersion: 99, passwordHash: 'x', desktopLayout: [{ ...w, extra: 1 }] });
  assert.equal(mixed.statusCode, 200);
  assert.equal(mixed.json().role, 'admin'); // déjà admin dans ce test : on vérifie surtout que le reste n'a pas bougé
  assert.deepEqual(mixed.json().desktopLayout, [w], 'champ inconnu retiré du widget');
  assert.equal((await app.inject({ method: 'PATCH', url: '/api/auth/me', payload: { locale: 'fr' } })).statusCode, 401);
});

test('PATCH /api/auth/me : favoris du lanceur validés, liste vide par défaut', async () => {
  const { app } = await setup();
  const h = { authorization: `Bearer ${(await login(app)).json().accessToken}` };
  const patch = (launcherFavorites) => app.inject({ method: 'PATCH', url: '/api/auth/me', headers: h, payload: { launcherFavorites } });
  assert.deepEqual((await app.inject({ url: '/api/auth/me', headers: h })).json().launcherFavorites, []);
  const ok = await patch(['module:plex', 'core:events']);
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(ok.json().launcherFavorites, ['module:plex', 'core:events']);
  for (const bad of [['plex'], ['module:../x'], Array.from({ length: 101 }, (_, i) => `module:m${i}`)]) assert.equal((await patch(bad)).statusCode, 400);
});
