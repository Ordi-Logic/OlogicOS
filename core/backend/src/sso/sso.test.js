import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSsoService } from './service.js';

const memDb = () => {
  const rows = [];
  return { rows, collection: () => ({
    createIndex: async () => 'ok',
    insertOne: async (d) => { rows.push(structuredClone(d)); return {}; },
    findOne: async (f) => structuredClone(rows.find((r) => r.hash === f.hash) ?? null),
    deleteOne: async (f) => { const i = rows.findIndex((r) => r.hash === f.hash); if (i >= 0) rows.splice(i, 1); return { deletedCount: i >= 0 ? 1 : 0 }; },
  }) };
};
const USERS = { u1: { _id: 'u1', email: 'a@x.test', role: 'operator', isActive: true }, u2: { _id: 'u2', email: 'b@x.test', role: 'viewer', isActive: false } };
const users = { findById: async (id) => USERS[id] ?? null };
const STATE = 's'.repeat(40);

function setup(now) {
  const svc = createSsoService({ db: memDb(), users, now });
  const web = svc.forModule('web-server');
  web.register({ callback: async (i) => (i === 's1' ? { url: 'https://site.test/_ologicos/sso/callback' } : null) });
  const codeOf = (r) => new URL(r.redirect).searchParams.get('code');
  return { svc, web, codeOf };
}

test('ticket : retour au site, usage unique, lié au module, à l\'instance et à l\'état', async () => {
  const { svc, web, codeOf } = setup();
  const r = await svc.issue({ user: { id: 'u1' }, moduleId: 'web-server', instanceId: 's1', state: STATE });
  const u = new URL(r.redirect); assert.equal(u.origin + u.pathname, 'https://site.test/_ologicos/sso/callback'); assert.equal(u.searchParams.get('state'), STATE);
  const code = codeOf(r);
  assert.equal(await web.redeem({ code, instanceId: 's1', state: 'autre'.padEnd(40, 'x') }), null, 'mauvais état : ticket brûlé');
  assert.equal(await web.redeem({ code, instanceId: 's1', state: STATE }), null, 'déjà consommé');
  const ok = codeOf(await svc.issue({ user: { id: 'u1' }, moduleId: 'web-server', instanceId: 's1', state: STATE }));
  assert.equal(await web.redeem({ code: ok, instanceId: 's2', state: STATE }), null, 'autre instance');
  const again = codeOf(await svc.issue({ user: { id: 'u1' }, moduleId: 'web-server', instanceId: 's1', state: STATE }));
  assert.deepEqual(await web.redeem({ code: again, instanceId: 's1', state: STATE }), { id: 'u1', email: 'a@x.test', displayName: null, role: 'operator', groupIds: [], allowedModules: '*' });
  const other = svc.forModule('autre-module'); other.register({ callback: async () => ({ url: 'https://x.test/cb' }) });
  const c3 = codeOf(await svc.issue({ user: { id: 'u1' }, moduleId: 'web-server', instanceId: 's1', state: STATE }));
  assert.equal(await other.redeem({ code: c3, instanceId: 's1', state: STATE }), null, 'ticket d\'un autre module');
});

test('ticket : expiration, compte suspendu, fournisseur absent ou URL invalide', async () => {
  let t = 1_000_000;
  const { svc, web, codeOf } = setup(() => t);
  const c = codeOf(await svc.issue({ user: { id: 'u1' }, moduleId: 'web-server', instanceId: 's1', state: STATE }));
  t += 61_000;
  assert.equal(await web.redeem({ code: c, instanceId: 's1', state: STATE }), null, 'expiré');
  const c2 = codeOf(await svc.issue({ user: { id: 'u2' }, moduleId: 'web-server', instanceId: 's1', state: STATE }));
  assert.equal(await web.redeem({ code: c2, instanceId: 's1', state: STATE }), null, 'compte suspendu');
  await assert.rejects(svc.issue({ user: { id: 'u1' }, moduleId: 'web-server', instanceId: 'inconnue', state: STATE }), { code: 'SSO_UNAVAILABLE' });
  await assert.rejects(svc.issue({ user: { id: 'u1' }, moduleId: 'sans-fournisseur', instanceId: 's1', state: STATE }), { code: 'SSO_UNAVAILABLE' });
  svc.forModule('js').register({ callback: async () => ({ url: 'javascript:alert(1)' }) });
  await assert.rejects(svc.issue({ user: { id: 'u1' }, moduleId: 'js', instanceId: 's1', state: STATE }), { code: 'SSO_UNAVAILABLE' });
  assert.equal(await web.redeem({ code: 'court', instanceId: 's1', state: STATE }), null);
});

test('compte de service : admis par le SSO (ticket échangeable), compte suspendu refusé', async () => {
  USERS.u3 = { _id: 'u3', email: 'svc@x.test', role: 'viewer', isActive: true, serviceOnly: true, allowedModules: [] };
  const { svc, web, codeOf } = setup();
  const r = await svc.issue({ user: { id: 'u3' }, moduleId: 'web-server', instanceId: 's1', state: STATE });
  const id = await web.redeem({ code: codeOf(r), instanceId: 's1', state: STATE });
  assert.equal(id?.id, 'u3');
  USERS.u3.isActive = false;
  const r2 = await svc.issue({ user: { id: 'u3' }, moduleId: 'web-server', instanceId: 's1', state: STATE });
  assert.equal(await web.redeem({ code: codeOf(r2), instanceId: 's1', state: STATE }), null);
});
