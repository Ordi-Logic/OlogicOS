// `allowedModules` borne aussi l'acquittement d'événements et le lancement manuel de jobs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { eventsRoutes } from './routes.js';
import { memoryRepos } from '../test-helpers.js';

async function setup() {
  const repos = memoryRepos();
  for (const moduleId of ['opnsense', 'ping-monitor']) await repos.events.insert({ type: `${moduleId}.x`, severity: 'warning', moduleId, instanceId: 'i' });
  await repos.events.insert({ type: 'system.x', severity: 'warning', moduleId: null, instanceId: null });
  const fw = await repos.jobs.ensure({ moduleId: 'opnsense', instanceId: 'fw1', jobId: 'poll' });
  const ping = await repos.jobs.ensure({ moduleId: 'ping-monitor', instanceId: 'p1', jobId: 'poll' });
  for (const [_id, moduleId] of [['fw1', 'opnsense'], ['p1', 'ping-monitor']]) await repos.instances.insert({ _id, moduleId, name: _id, visibility: 'shared', ownerId: 'u1' });
  const ran = [];
  const user = { _id: 'u2', role: 'operator', allowedModules: ['ping-monitor'] };
  const app = Fastify();
  app.decorate('requireRole', () => async () => {});
  app.addHook('onRequest', async (req) => { req.currentUser = user; });
  await eventsRoutes(app, { eventsRepo: repos.events, jobsRepo: repos.jobs, scheduler: { nextRun: () => null, runNow: async (m) => { ran.push(m); return { status: 'ok' }; } }, instancesRepo: repos.instances });
  const post = (url) => app.inject({ method: 'POST', url });
  const jobIds = async () => (await app.inject({ url: '/api/jobs' })).json().map((j) => j.id);
  return { repos, fw, ping, ran, post, user, jobIds };
}

test('acquittement : 404 sur l\'événement d\'un module hors droits, rien n\'est modifié', async () => {
  const { repos, post } = await setup();
  assert.equal((await post('/api/events/e1/ack')).statusCode, 404);
  assert.equal((await repos.events.list({})).find((e) => e._id === 'e1').ack, false);
  assert.equal((await post('/api/events/e2/ack')).statusCode, 200);
  assert.equal((await post('/api/events/e3/ack')).statusCode, 200);
});

test('lancement de job : 404 sur le job d\'un module hors droits, rien n\'est exécuté', async () => {
  const { fw, ping, ran, post } = await setup();
  assert.equal((await post(`/api/jobs/${fw._id}/run`)).statusCode, 404);
  assert.deepEqual(ran, []);
  assert.equal((await post(`/api/jobs/${ping._id}/run`)).statusCode, 200);
  assert.deepEqual(ran, ['ping-monitor']);
});

test('job d\'une instance privée : visible et relançable par son propriétaire ou un administrateur seulement', async () => {
  const { repos, ping, ran, post, user, jobIds } = await setup();
  await repos.instances.update('p1', { set: { visibility: 'private' }, unset: {} });
  assert.deepEqual(await jobIds(), []);
  assert.equal((await post(`/api/jobs/${ping._id}/run`)).statusCode, 404);
  assert.deepEqual(ran, []);
  user._id = 'u1';
  assert.deepEqual(await jobIds(), [String(ping._id)]);
  Object.assign(user, { _id: 'u3', role: 'admin' });
  assert.equal((await post(`/api/jobs/${ping._id}/run`)).statusCode, 200);
});

test('journal : `payload.by` résolu en courriel (`actor`), absent pour un compte inconnu, MCP ou un événement ancien', async () => {
  const repos = memoryRepos();
  const u = await repos.users.create({ email: 'marie@example.test' });
  for (const by of [u._id, 'compte-supprime', 'mcp', undefined]) await repos.events.insert({ type: 'proxmox-ve.action', severity: 'info', moduleId: 'proxmox-ve', instanceId: 'i', payload: by ? { by } : {} });
  const app = Fastify();
  app.decorate('requireRole', () => async () => {});
  app.addHook('onRequest', async (req) => { req.currentUser = { role: 'admin', allowedModules: '*' }; });
  await eventsRoutes(app, { eventsRepo: repos.events, usersRepo: repos.users });
  const rows = (await app.inject({ method: 'GET', url: '/api/events' })).json();
  const actor = (by) => rows.find((e) => e.payload.by === by).actor;
  assert.equal(actor(u._id), 'marie@example.test');
  assert.deepEqual(['compte-supprime', 'mcp', undefined].map(actor), [undefined, undefined, undefined]);
});
