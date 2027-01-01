import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { createAlertPolicies } from './service.js';
import { alertPolicyRoutes } from './routes.js';

const manifest = { alertDefinitions: [{ eventKey: 'm.down', defaultSeverity: 'error', label: { fr: 'a', en: 'a' } }, { eventKey: 'm.slow', defaultSeverity: 'warning', label: { fr: 'b', en: 'b' } }] };
const later = () => new Promise((r) => setTimeout(r, 5));

function repo(doc) {
  return {
    doc,
    findById: async () => { await later(); return structuredClone(doc); },
    update: async (_id, { set }) => { await later(); Object.assign(doc, structuredClone(set)); },
  };
}
const service = (instances) => createAlertPolicies({ instances, registry: new Map([['m', { manifest }]]), getJobIntervalMs: async () => null });

test('deux modifications simultanées d\'alertes différentes sont toutes deux conservées', async () => {
  const instances = repo({ _id: 'i1', moduleId: 'm', alertPolicies: {} });
  const alerts = service(instances);
  await Promise.all([alerts.patchOne('i1', 'm.down', { enabled: false }), alerts.patchOne('i1', 'm.slow', { enabled: false })]);
  assert.deepEqual(Object.keys(instances.doc.alertPolicies).sort(), ['m.down', 'm.slow']);
});

test('lecture : l\'instance privée d\'un autre compte est introuvable', async () => {
  const app = Fastify();
  let current = { _id: 'b', role: 'operator', allowedModules: '*' };
  app.decorate('requireRole', () => async () => {});
  app.addHook('onRequest', async (req) => { req.currentUser = current; });
  await app.register(alertPolicyRoutes, { alerts: { get: async () => ({ secret: 1 }) }, instances: { findById: async () => ({ _id: 'i1', moduleId: 'm', visibility: 'private', ownerId: 'a' }) } });
  const get = async () => (await app.inject({ url: '/api/instances/i1/alert-policies' })).statusCode;
  assert.equal(await get(), 404);
  current = { _id: 'a', role: 'viewer', allowedModules: '*' };
  assert.equal(await get(), 200);
  current = { _id: 'z', role: 'admin', allowedModules: '*' };
  assert.equal(await get(), 200);
  await app.close();
});
