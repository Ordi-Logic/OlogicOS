// Rôle maître : bail unique, relais par priorité, auto-retrait, bascule volontaire, retour automatique, aptitude.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryLeaseStore } from './master-lease.js';
import { createMasterNode } from './master-node.js';

/** Horloge commune (serveur Mongo + nœuds) avancée à la main ; `loop` n'est jamais utilisée (tick explicite). */
function world({ secondaries = [] } = {}) {
  const w = { t: 1_000_000, sec: secondaries };
  w.store = createMemoryLeaseStore({ clock: () => w.t, secondaries: async () => w.sec });
  w.node = (id, kind, o = {}) => {
    const events = []; const store = o.store ?? w.store;
    const n = createMasterNode({ store, id, kind, version: '1.0.0', check: 'k', log: {}, mono: () => w.t, describe: async () => ({ modules: ['a'], channelUrl: `https://${id}:3001`, fingerprint: `fp-${id}`, ...(o.info ?? {}) }), timings: { renewMs: 1e9, pollMs: 1e9 }, ...o });
    n.onChange = (s, d) => events.push([s, d.reason]);
    n.events = events; return n;
  };
  return w;
}
const SEC = [{ id: 's1', name: 'S1', priority: 1 }, { id: 's2', name: 'S2', priority: 2 }];

test('sans secondaire désigné : le maître démarre toujours actif et une panne de la base ne le retire pas', async () => {
  const w = world(); let broken = false;
  const store = { ...w.store, renew: async (o) => { if (broken) throw new Error('down'); return w.store.renew(o); }, secondaries: async () => { if (broken) throw new Error('down'); return []; } };
  const p = w.node('p', 'primary', { store });
  assert.equal(await p.start(), 'active');
  broken = true; w.t += 120_000; await p.tick();
  assert.equal(p.state, 'active');
  // Un second maître sur la même base (cas existant, ex. poste de développement) démarre aussi, sans bloquer le premier.
  broken = false;
  const other = w.node('q', 'primary'); assert.equal(await other.start(), 'active');
  await p.tick(); assert.equal(p.state, 'active'); assert.deepEqual(p.events, [['active', 'BOOT']]);
  await p.stop(); await other.stop();
});

test('panne du principal : le premier secondaire prend le relais, le second attend ; le principal revient en veille', async () => {
  const w = world({ secondaries: SEC });
  const p = w.node('p', 'primary'); const s1 = w.node('s1', 'secondary'); const s2 = w.node('s2', 'secondary');
  assert.equal(await p.start(), 'active');
  assert.deepEqual([await s1.start(), await s2.start()], ['standby', 'standby']);
  w.t += 20_000; await p.tick(); w.t += 20_000; await s1.tick(); assert.equal(s1.state, 'standby', 'bail renouvelé : pas de relais');
  assert.deepEqual(s1.target(), { url: 'https://p:3001', fingerprint: 'fp-p', kind: 'primary' });
  w.t += 11_000; // le principal ne renouvelle plus
  await s2.tick(); assert.equal(s2.state, 'standby', 's2 laisse la priorité à s1');
  await s1.tick(); assert.equal(s1.state, 'active');
  await s2.tick(); assert.equal(s2.state, 'standby');
  // L'ancien principal ne peut plus renouveler : retrait, sans reprise en boucle (allowSelf épuisé).
  await p.tick(); assert.deepEqual([p.state, p.events.at(-1)], ['standby', ['standby', 'FENCED']]);
  await p.tick(); assert.equal(p.state, 'standby');
  // Redémarré : toujours en veille.
  const p2 = w.node('p', 'primary'); assert.equal(await p2.start(), 'standby');
  assert.equal((await w.store.read()).term, 2);
  // Le relais tombe à son tour, le principal est en veille : il reprend.
  w.t += 31_000; await p2.tick(); assert.equal(p2.state, 'active');
  for (const n of [p, p2, s1, s2]) await n.stop();
});

test('second secondaire : prend le relais si le premier ne répond pas', async () => {
  const w = world({ secondaries: SEC });
  const p = w.node('p', 'primary'); const s2 = w.node('s2', 'secondary');
  await p.start(); await s2.start();
  w.t += 31_000; await s2.tick(); assert.equal(s2.state, 'standby');
  w.t += 8_000; await s2.tick(); assert.equal(s2.state, 'active');
  await p.stop(); await s2.stop();
});

test('auto-retrait : sans renouvellement pendant 25 s, le maître se retire AVANT l\'expiration du bail', async () => {
  const w = world({ secondaries: SEC }); let broken = false;
  const store = { ...w.store, renew: async (o) => { if (broken) throw new Error('down'); return w.store.renew(o); } };
  const p = w.node('p', 'primary', { store }); await p.start();
  broken = true; w.t += 24_000; await p.tick(); assert.equal(p.state, 'active');
  w.t += 1_000; await p.tick(); assert.deepEqual([p.state, p.events.at(-1)[1]], ['standby', 'FENCED']);
  assert.ok((await w.store.read()).remainingMs > 0, 'retiré avant que le bail ne soit libre');
  await p.stop();
});

test('redémarrage du même nœud : reprise immédiate, sans changement de mandat ; deux processus de même identité ne se disputent pas le bail', async () => {
  const w = world({ secondaries: SEC });
  const a = w.node('p', 'primary'); await a.start();
  const b = w.node('p', 'primary'); assert.equal(await b.start(), 'active');
  assert.equal((await w.store.read()).term, 1);
  await a.tick(); assert.equal(a.state, 'standby'); await a.tick(); assert.equal(a.state, 'standby'); await b.tick(); assert.equal(b.state, 'active');
  // Prolongation pendant une mise à jour.
  await b.hold(180_000); w.t += 100_000;
  const s1 = w.node('s1', 'secondary'); await s1.start(); await s1.tick(); assert.equal(s1.state, 'standby');
  for (const n of [a, b, s1]) await n.stop();
});

test('bascule volontaire : le maître s\'arrête d\'abord, puis libère le bail pour le nœud demandé seulement', async () => {
  const w = world({ secondaries: SEC });
  const p = w.node('p', 'primary'); const s1 = w.node('s1', 'secondary'); const s2 = w.node('s2', 'secondary');
  await p.start(); await s1.start(); await s2.start();
  await w.store.requestTransfer('s2');
  await p.tick(); assert.deepEqual([p.state, p.events.at(-1)], ['active', ['leaving', 'TRANSFER']]);
  await s2.tick(); assert.equal(s2.state, 'standby', 'bail encore tenu pendant l\'arrêt');
  await p.release('s2'); assert.equal(p.state, 'standby');
  await s1.tick(); await p.tick(); assert.deepEqual([s1.state, p.state], ['standby', 'standby']);
  await s2.tick(); assert.equal(s2.state, 'active');
  for (const n of [p, s1, s2]) await n.stop();
});

test('bascule vers un nœud qui ne répond pas : un autre nœud reprend après le délai', async () => {
  const w = world({ secondaries: SEC }); const p = w.node('p', 'primary'); await p.start();
  await w.store.requestTransfer('s2'); await p.tick(); await p.release('s2');
  await p.tick(); assert.equal(p.state, 'standby'); w.t += 61_000; await p.tick(); assert.equal(p.state, 'active');
  await p.stop();
});

test('retour automatique : désactivé par défaut, sinon après un délai de stabilité', async () => {
  const w = world({ secondaries: SEC }); const s1 = w.node('s1', 'secondary');
  await w.store.ensure(); await s1.start(); await s1.tick(); assert.equal(s1.state, 'active');
  const p = w.node('p', 'primary'); assert.equal(await p.start(), 'standby');
  const run = async (s) => { for (let i = 0; i < s; i += 20) { w.t += 20_000; await s1.tick(); await p.tick(); } };
  await run(400); assert.equal((await w.store.read()).requestedTo, null);
  await w.store.setConfig({ failback: true, failbackDelaySeconds: 60 });
  await run(20); // déjà stable depuis longtemps
  await s1.tick(); assert.deepEqual(s1.events.at(-1), ['leaving', 'TRANSFER']);
  await s1.release('p'); await p.tick(); assert.equal(p.state, 'active');
  await p.stop(); await s1.stop();
});

test('aptitude : version ou clés différentes bloquent le relais, un module absent avertit seulement ; secondaire retiré = jamais actif', async () => {
  const w = world({ secondaries: SEC }); const p = w.node('p', 'primary', { info: { modules: ['a', 'b'] } }); await p.start();
  const old = w.node('s1', 'secondary', { version: '0.9.0' }); await old.start();
  const key = w.node('s2', 'secondary', { check: 'autre' }); await key.start();
  assert.deepEqual([old.readiness.reasons, key.readiness.reasons], [['VERSION_MISMATCH'], ['KEY_MISMATCH']]);
  assert.deepEqual([old.readiness.warnings, old.readiness.missing], [['MODULES_MISSING'], ['b']]);
  w.t += 60_000; await old.tick(); await key.tick(); w.t += 20_000; await old.tick(); await key.tick();
  assert.deepEqual([old.state, key.state], ['standby', 'standby']);
  const ok = w.node('s1', 'secondary'); await ok.start(); w.sec = [];
  await ok.tick(); assert.equal(ok.state, 'standby');
  w.sec = SEC; await ok.tick(); assert.equal(ok.state, 'active');
  assert.ok(await ok.mayRelay('p')); assert.ok(await ok.mayRelay('s2')); assert.equal(await ok.mayRelay('inconnu'), false);
  assert.deepEqual((await ok.masters()).map((m) => m.url), ['https://p:3001', 'https://s1:3001', 'https://s2:3001']);
  for (const n of [p, old, key, ok]) await n.stop();
});
