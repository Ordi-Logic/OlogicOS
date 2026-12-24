import { isPushEndpoint } from './endpoint.js';

const endpoint = { type: 'string', minLength: 20, maxLength: 1000 };
const key = { type: 'string', pattern: '^[A-Za-z0-9_-]+={0,2}$', minLength: 8, maxLength: 200 };
const byEndpoint = { type: 'object', required: ['endpoint'], additionalProperties: false, properties: { endpoint } };
const subscription = {
  type: 'object', required: ['endpoint', 'keys'], additionalProperties: false,
  properties: { endpoint, keys: { type: 'object', required: ['p256dh', 'auth'], additionalProperties: false, properties: { p256dh: key, auth: key } } },
};

/** Abonnements push de l'utilisateur courant (routes authentifiées par la garde globale). */
export async function pushRoutes(app, { push }) {
  app.get('/api/push/public-key', async () => ({ publicKey: await push.publicKey() }));

  app.post('/api/push/subscriptions', { schema: { body: subscription } }, async (req, reply) => {
    if (!isPushEndpoint(req.body.endpoint)) return reply.code(400).send({ error: 'unsupported_push_service' });
    await push.subscribe(req.currentUser, req.body);
    return { ok: true };
  });

  app.delete('/api/push/subscriptions', { schema: { body: byEndpoint } }, async (req) => {
    if (await push.own(req.currentUser, req.body.endpoint)) await push.remove(req.body.endpoint);
    return { ok: true };
  });

  app.post('/api/push/test', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } }, schema: { body: byEndpoint } }, async (req, reply) => {
    const sub = await push.own(req.currentUser, req.body.endpoint);
    if (!sub) return reply.code(404).send({ error: 'not_found' });
    if (!(await push.test(req.currentUser, sub))) return reply.code(502).send({ error: 'push_failed' });
    return { ok: true };
  });
}
