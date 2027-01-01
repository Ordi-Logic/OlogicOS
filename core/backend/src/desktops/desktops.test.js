import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildServer } from '../server.js';
import { loadConfig } from '../config/env.js';
import { hashPassword } from '../auth/password.js';
import { memoryRepos } from '../test-helpers.js';

const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent' });
const widget = (id, extra = {}) => ({ id, moduleId: 'ping-monitor', mode: 'single', x: 0, y: 0, w: 4, h: 3, ...extra });

async function setup(layout = []) {
  const repos = memoryRepos();
  const a = await repos.users.create({ email: 'a@x.io', passwordHash: await hashPassword('correct-horse'), role: 'admin', desktopLayout: layout });
  await repos.users.create({ email: 'b@x.io', passwordHash: await hashPassword('correct-horse'), role: 'viewer', locale: 'en' });
  const app = await buildServer({ withDb: false, repos, config });
  const tokenOf = async (email) => (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct-horse' } })).json().accessToken;
  const call = (token) => (method, url, payload) => app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });
  return { app, repos, a, A: call(await tokenOf('a@x.io')), B: call(await tokenOf('b@x.io')) };
}

test('sans JWT : 401', async () => {
  const { app } = await setup();
  assert.equal((await app.inject({ url: '/api/desktops' })).statusCode, 401);
});

test('migration : l\'ancienne disposition devient le bureau « Principal / NOC », idempotente et non destructive', async () => {
  const layout = [widget('w1', { displayMode: 'carousel' }), widget('w2', { x: 4 })];
  const { A, B, repos, a } = await setup(layout);
  const first = (await A('GET', '/api/desktops')).json();
  assert.equal(first.length, 1);
  assert.equal(first[0].name, 'Principal / NOC');
  assert.deepEqual(first[0].widgets, layout);
  assert.equal(first[0].rev, 0);
  const second = (await A('GET', '/api/desktops')).json();
  assert.equal(second.length, 1);
  assert.equal(second[0].id, first[0].id);
  assert.deepEqual(a.desktopLayout, layout, 'users.desktopLayout est conservé');
  assert.equal((await repos.users.findById(a._id)).desktopLayout.length, 2);
  // Utilisateur sans disposition, locale en : bureau vide au nom anglais.
  const b = (await B('GET', '/api/desktops')).json();
  assert.deepEqual([b[0].name, b[0].widgets], ['Main / NOC', []]);
});

test('migration concurrente : un seul bureau initial', async () => {
  const { A } = await setup([widget('w1')]);
  const rs = await Promise.all([A('GET', '/api/desktops'), A('GET', '/api/desktops'), A('GET', '/api/desktops')]);
  assert.ok(rs.every((r) => r.statusCode === 200));
  assert.equal((await A('GET', '/api/desktops')).json().length, 1);
});

test('création, limite de 8, renommage, ordre, suppression', async () => {
  const { A } = await setup();
  await A('GET', '/api/desktops');
  for (let i = 0; i < 7; i++) assert.equal((await A('POST', '/api/desktops', { name: `Bureau ${i}` })).statusCode, 201);
  const over = await A('POST', '/api/desktops', { name: 'trop' });
  assert.equal(over.statusCode, 409);
  assert.equal(over.json().error, 'desktop_limit');

  let list = (await A('GET', '/api/desktops')).json();
  assert.equal(list.length, 8);
  assert.deepEqual(list.map((d) => d.order), [0, 1, 2, 3, 4, 5, 6, 7]);

  const renamed = await A('PUT', `/api/desktops/${list[1].id}`, { rev: 0, name: 'Réseau & Wi-Fi', icon: 'wifi', accentThemeOverride: 'amber' });
  assert.equal(renamed.statusCode, 200);
  assert.deepEqual([renamed.json().name, renamed.json().icon, renamed.json().accentThemeOverride, renamed.json().rev], ['Réseau & Wi-Fi', 'wifi', 'amber', 1]);

  const ids = list.map((d) => d.id).reverse();
  list = (await A('PUT', '/api/desktops/order', { ids })).json();
  assert.deepEqual(list.map((d) => d.id), ids);
  assert.equal((await A('PUT', '/api/desktops/order', { ids: ids.slice(1) })).statusCode, 400, 'liste incomplète refusée');
  assert.equal((await A('PUT', '/api/desktops/order', { ids: [...ids.slice(1), 'inconnu'] })).statusCode, 400);

  assert.equal((await A('DELETE', `/api/desktops/${ids[0]}`)).statusCode, 200);
  list = (await A('GET', '/api/desktops')).json();
  assert.equal(list.length, 7);
  assert.deepEqual(list.map((d) => d.order), [0, 1, 2, 3, 4, 5, 6], 'renumérotation contiguë');
});

test('le dernier bureau ne peut pas être supprimé', async () => {
  const { A } = await setup();
  const [d] = (await A('GET', '/api/desktops')).json();
  const r = await A('DELETE', `/api/desktops/${d.id}`);
  assert.equal(r.statusCode, 409);
  assert.equal(r.json().error, 'last_desktop');
});

test('compare-and-set sur rev : 409 desktop_conflict, 404 si inconnu', async () => {
  const { A } = await setup();
  const [d] = (await A('GET', '/api/desktops')).json();
  const ok = await A('PUT', `/api/desktops/${d.id}`, { rev: 0, widgets: [widget('w1')] });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().rev, 1);
  const stale = await A('PUT', `/api/desktops/${d.id}`, { rev: 0, widgets: [] });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.json().error, 'desktop_conflict');
  assert.equal((await A('GET', '/api/desktops')).json()[0].widgets.length, 1, 'rien n\'a été écrasé');
  assert.equal((await A('PUT', '/api/desktops/inconnu', { rev: 0, name: 'x' })).statusCode, 404);
});

test('isolation : un utilisateur ne lit ni ne modifie le bureau d\'un autre', async () => {
  const { A, B } = await setup([widget('w1')]);
  const [da] = (await A('GET', '/api/desktops')).json();
  const [db] = (await B('GET', '/api/desktops')).json();
  assert.notEqual(da.id, db.id);
  assert.equal((await B('PUT', `/api/desktops/${da.id}`, { rev: 0, name: 'piraté' })).statusCode, 404);
  assert.equal((await B('DELETE', `/api/desktops/${da.id}`)).statusCode, 404);
  assert.equal((await B('PUT', '/api/desktops/order', { ids: [da.id] })).statusCode, 400);
  assert.equal((await A('GET', '/api/desktops')).json()[0].name, 'Principal / NOC');
});

test('validation : couleur libre, icône hors liste, widget invalide, champs inconnus, corps vide', async () => {
  const { A } = await setup();
  const [d] = (await A('GET', '/api/desktops')).json();
  const put = (payload) => A('PUT', `/api/desktops/${d.id}`, payload);
  assert.equal((await put({ rev: 0, accentThemeOverride: '#ff0000' })).statusCode, 400);
  assert.equal((await put({ rev: 0, icon: 'skull' })).statusCode, 400);
  assert.equal((await put({ rev: 0, name: '   ' })).statusCode, 400);
  assert.equal((await put({ rev: 0, name: 'x'.repeat(41) })).statusCode, 400);
  assert.equal((await put({ rev: 0, widgets: [{ id: 'w', moduleId: 'Bad Module', mode: 'single', x: 0, y: 0, w: 1, h: 1 }] })).statusCode, 400);
  assert.equal((await put({ rev: 0, widgets: Array.from({ length: 61 }, (_, i) => widget(`w${i}`)) })).statusCode, 400);
  assert.equal((await put({ rev: 0 })).statusCode, 400, 'rien à modifier');
  assert.equal((await A('POST', '/api/desktops', { name: 'ok', icon: 'skull' })).statusCode, 400);
  // `null` rétablit l'accent du thème.
  assert.equal((await put({ rev: 0, accentThemeOverride: 'violet' })).json().accentThemeOverride, 'violet');
  assert.equal((await put({ rev: 1, accentThemeOverride: null })).json().accentThemeOverride, null);
});

test('partage : bureau partagé en lecture seule, widgets d\'instances privées retirés, duplication privée', async () => {
  const { A, B, repos, a } = await setup();
  repos.instances._all.push(
    { _id: 'iPriv', moduleId: 'ping-monitor', name: 'privée', ownerId: String(a._id), visibility: 'private' },
    { _id: 'iPub', moduleId: 'ping-monitor', name: 'publique', ownerId: String(a._id), visibility: 'shared' },
  );
  const mine = (await A('GET', '/api/desktops')).json()[0];
  assert.equal(mine.visibility, 'private');
  assert.deepEqual((await B('GET', '/api/desktops/shared')).json(), [], 'privé par défaut : invisible');
  const widgets = [widget('w1', { instanceId: 'iPriv' }), widget('w2', { instanceId: 'iPub' }), widget('w3', { mode: 'aggregate', includedInstanceIds: ['iPriv', 'iPub'] })];
  const put = await A('PUT', `/api/desktops/${mine.id}`, { rev: mine.rev, visibility: 'shared', widgets });
  assert.equal(put.json().visibility, 'shared');
  const seen = (await B('GET', '/api/desktops/shared')).json();
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].widgets.map((w) => w.id), ['w2', 'w3']);
  assert.deepEqual(seen[0].widgets[1].includedInstanceIds, ['iPub']);
  assert.ok(!JSON.stringify(seen).includes('iPriv'));
  // Lecture seule : B ne peut ni modifier ni supprimer le bureau d'un autre.
  assert.equal((await B('PUT', `/api/desktops/${mine.id}`, { rev: 1, name: 'x' })).statusCode, 404);
  assert.equal((await B('DELETE', `/api/desktops/${mine.id}`)).statusCode, 404);
  const dup = await B('POST', `/api/desktops/${mine.id}/duplicate`);
  assert.equal(dup.statusCode, 201);
  assert.equal(dup.json().visibility, 'private');
  assert.deepEqual(dup.json().widgets.map((w) => w.id), ['w2', 'w3']);
  assert.equal((await A('POST', `/api/desktops/${mine.id}/duplicate`)).statusCode, 404, 'pas de copie de son propre bureau');
});

test('modèle de widget : conservé à l\'enregistrement, identifiant invalide refusé', async () => {
  const { app, A } = await setup();
  const [desk] = (await A('GET', '/api/desktops')).json();
  const w = widget('w1', { variant: 'top-domains' });
  assert.equal((await A('PUT', `/api/desktops/${desk.id}`, { rev: desk.rev, widgets: [w] })).statusCode, 200);
  const [after] = (await A('GET', '/api/desktops')).json();
  assert.equal(after.widgets[0].variant, 'top-domains');
  assert.equal((await A('PUT', `/api/desktops/${desk.id}`, { rev: after.rev, widgets: [{ ...w, variant: '../x' }] })).statusCode, 400);
  const mobile = (await A('PUT', `/api/desktops/${desk.id}`, { rev: after.rev, widgets: [{ ...w, mobileOrder: 0, mobileHeight: 'l' }] })).json();
  assert.deepEqual([mobile.widgets[0].mobileOrder, mobile.widgets[0].mobileHeight], [0, 'l']);
  assert.equal((await A('PUT', `/api/desktops/${desk.id}`, { rev: mobile.rev, widgets: [{ ...w, mobileHeight: 'xl' }] })).statusCode, 400);
  await app.close();
});
