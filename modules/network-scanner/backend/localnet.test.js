import test from 'node:test';
import assert from 'node:assert/strict';
import { localSubnets, macReasonFor } from './localnet.js';

test('macReasonFor : segment local vs hors segment', () => {
  const subnets = localSubnets({ eth0: [{ family: 'IPv4', address: '192.168.1.10', netmask: '255.255.255.0', internal: false }, { family: 'IPv4', address: '127.0.0.1', netmask: '255.0.0.0', internal: true }] });
  assert.equal(subnets.length, 1);
  assert.equal(macReasonFor('192.168.1.50', subnets), 'unresolved');
  assert.equal(macReasonFor('192.168.2.50', subnets), 'not-local-segment');
});

import { nmapArpLookup } from './nmap.js';
test('nmapArpLookup : IP invalide refusée, binaire absent → null', async () => {
  assert.equal(await nmapArpLookup('pas-une-ip'), null);
  assert.equal(await nmapArpLookup('10.0.0.5', { bin: '/nonexistent/nmap' }), null);
});
