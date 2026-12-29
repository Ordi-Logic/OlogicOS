import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { createWolConnector, parseMac, magicPacket } from './wol.js';

test('wol : émet un paquet magique de 102 octets', async () => {
  const server = dgram.createSocket('udp4');
  await new Promise((r) => server.bind(0, '127.0.0.1', r));
  const received = new Promise((r) => server.once('message', r));
  try {
    const wol = createWolConnector({ allowLoopback: true });
    const res = await wol.wake('AA:BB:CC:DD:EE:0F', { broadcasts: ['127.0.0.1'], port: server.address().port, repeat: 1 });
    assert.deepEqual(res, { ok: true, packets: 1 });
    const msg = await received;
    assert.equal(msg.length, 102);
    assert.deepEqual(msg, magicPacket(parseMac('aa-bb-cc-dd-ee-0f')));
  } finally { server.close(); }
});

test('wol : MAC et destinations refusées', async () => {
  const wol = createWolConnector();
  for (const mac of ['', 'aa:bb:cc:dd:ee', 'ff:ff:ff:ff:ff:ff', '00:00:00:00:00:00', 'aa:bb-cc:dd:ee:00']) {
    await assert.rejects(wol.wake(mac), { code: 'INVALID_TARGET' });
  }
  for (const ip of ['8.8.8.8', '127.0.0.1', 'host']) {
    await assert.rejects(wol.wake('aa:bb:cc:dd:ee:00', { broadcasts: [ip] }), { code: 'INVALID_TARGET' });
  }
});
