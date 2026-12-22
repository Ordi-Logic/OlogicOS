// network-topology : appareils absents = statut passif « offline », jamais d'alerte sur le bus.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../../../modules-pro/network-topology/backend/engine.js';
import { summarize, filterGraph } from '../../../modules-pro/network-topology/backend/graph.js';

const node = (key, role, extra = {}) => ({ key, role, name: key, macs: [], ips: [], status: 'up', level: 1, vlans: [], sources: [], meta: {}, parent: null, children: 0, manual: false, ...extra });
const edge = (a, b) => ({ id: `${a}||${b}`, a: { node: a, port: null }, b: { node: b, port: null }, kind: 'wifi', status: 'up', vlans: [], sources: [] });

function harness(days = 14) {
  const known = new Map(); const emitted = [];
  const store = {
    getLayout: async () => ({}), saveSnapshot: async () => {},
    upsertKnown: async (items) => { for (const i of items) known.set(i.key, { key: i.key, node: structuredClone(i.node), edge: structuredClone(i.edge), lastSeenAt: i.seenAt }); },
    listKnown: async () => [...known.values()],
  };
  let facts = [];
  const ctx = { events: { emit: (...a) => emitted.push(a) }, logger: {}, facts: () => facts };
  return { store, ctx, known, emitted, setFacts: (f) => { facts = f; }, days };
}

test('un client Wi-Fi qui disparaît : nœud offline réinjecté, aucun événement d\'alerte', async () => {
  const h = harness();
  const phone = node('mac:aa', 'endpoint', { meta: { wifi: true } });
  const live = { nodes: [node('ap', 'wifi-ap'), phone], edges: [edge('ap', 'mac:aa')], anomalies: [] };
  const cur = { v: live };
  const eng = createEngine(h.ctx, h.store, { correlate: () => cur.v, collect: async () => ({ facts: [], cache: new Map(), failed: [] }) });
  await eng.build({}); cur.v = { nodes: [node('ap', 'wifi-ap')], edges: [], anomalies: [] };
  const g = await eng.build({});
  const ghost = g.nodes.find((n) => n.key === 'mac:aa');
  assert.equal(ghost.status, 'offline'); assert.equal(ghost.meta.offline, true); assert.ok(ghost.meta.lastSeenAt);
  assert.equal(g.edges.length, 1); assert.equal(g.edges[0].offline, true);
  assert.deepEqual(h.emitted.filter((e) => e[2]?.severity || e[2]?.persist), []);
  assert.ok(h.emitted.every((e) => e[0] === 'network-topology.rebuilt'));
  assert.equal(summarize(g).nodes, 1); assert.equal(summarize(g).offline, 1);
  assert.equal(filterGraph(g, { hideOffline: true }).nodes.length, 1);
  assert.equal(filterGraph({ ...g, nodes: [...g.nodes, node('pc', 'endpoint')] }, { infraOnly: true }).nodes.every((n) => n.role === 'wifi-ap'), true);
});
