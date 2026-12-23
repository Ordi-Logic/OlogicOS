import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex, matchLease, loadLeases } from '../../../modules-homelab/network-scanner/backend/leases.js';

const MAC = 'aa:bb:cc:dd:ee:50';

test('baux DHCP : rapprochement par MAC, repli IP prudent, fusion de deux sources', () => {
  const idx = buildIndex([
    { mac: MAC, ip: '10.0.0.50', name: null, type: 'dynamic', port: 'gi1/0/4', device: 'sw1' },
    { mac: 'AABB.CCDD.EE50', ip: '10.0.0.50', name: 'nas', type: 'reserved', port: null, device: 'fw' },
  ]);
  const want = { name: 'nas', type: 'reserved', port: 'gi1/0/4', device: 'sw1' };
  assert.deepEqual(matchLease(idx, { ip: '10.0.0.99', mac: MAC }), want);
  assert.deepEqual(matchLease(idx, { ip: '10.0.0.50', mac: null }), want);
  // Autre appareil sur l'IP du bail, ou site distant : pas de rapprochement par IP.
  assert.equal(matchLease(idx, { ip: '10.0.0.50', mac: '00:11:22:33:44:55' }), null);
  assert.equal(matchLease(idx, { ip: '10.0.0.50', mac: null }, { macOnly: true }), null);
  assert.equal(matchLease(null, { ip: '10.0.0.50' }), undefined);
  assert.equal(matchLease({ ...idx, partial: true }, { ip: '10.0.0.7' }), undefined);
});

test('baux DHCP : outils MCP appelés avec les droits de l\'instance, source en panne ignorée', async () => {
  const calls = [];
  const ctx = { mcp: { callTool: async (name, args, o) => {
    calls.push({ name, userId: o.userId });
    if (name === 'ologicos_list_instances') return { found: true, value: [{ moduleId: 'network-devices', instanceId: 'sw', name: 'sw1' }, { moduleId: 'opnsense', instanceId: 'fw', name: 'fw' }, { moduleId: 'plex', instanceId: 'p' }] };
    if (name === 'opnsense_list_dhcp_leases') return { found: true, isError: true };
    return { found: true, value: { hosts: [{ mac: MAC, ip: '10.0.0.50', hostname: 'nas', dhcpType: 'manual', port: 'gi1/0/4' }] } };
  } } };
  const idx = await loadLeases({ visibility: 'private', ownerId: 'u1' }, ctx);
  assert.equal(idx.partial, true);
  assert.deepEqual(matchLease(idx, { mac: MAC }), { name: 'nas', type: 'reserved', port: 'gi1/0/4', device: 'sw1' });
  assert.deepEqual(calls.map((c) => c.name).sort(), ['network_devices_get_topology_facts', 'ologicos_list_instances', 'opnsense_list_dhcp_leases']);
  assert.ok(calls.every((c) => c.userId === 'u1'));
  calls.length = 0;
  await loadLeases({ visibility: 'shared', ownerId: 'u1' }, ctx);
  assert.ok(calls.every((c) => c.userId === 'network-scanner:shared'));
  assert.equal(await loadLeases({}, {}), null);
});
