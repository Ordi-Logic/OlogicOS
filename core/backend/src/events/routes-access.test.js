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
  const ran = [];
  const app = Fastify();
  app.decorate('requireRole', () => async () => {});
  app.addHook('onRequest', async (req) => { req.currentUser = { role: 'operator', allowedModules: ['ping-monitor'] }; });
  await eventsRoutes(app, { eventsRepo: repos.events, jobsRepo: repos.jobs, scheduler: { nextRun: () => null, runNow: async (m) => { ran.push(m); return { status: 'ok' }; } } });
  const post = (url) => app.inject({ method: 'POST', url });
  return { repos, fw, ping, ran, post };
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
