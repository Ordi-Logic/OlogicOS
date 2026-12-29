import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createNutConnector } from './nut.js';

async function fakeNut(reply) {
  const server = net.createServer((s) => s.on('data', (d) => { const out = reply(String(d).trim()); if (out !== null) s.end(out); }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { target: { host: '127.0.0.1', port: server.address().port, timeoutMs: 300 }, close: () => server.close() };
}
const nut = createNutConnector({ allowLoopback: true });

test('nut : liste les onduleurs et les variables', async () => {
  const s = await fakeNut((cmd) => (cmd === 'LIST UPS'
    ? 'BEGIN LIST UPS\nUPS eaton "Rack \\"A\\""\nEND LIST UPS\n'
    : 'BEGIN LIST VAR eaton\nVAR eaton ups.status "OB DISCHRG"\nVAR eaton battery.charge "80"\nEND LIST VAR eaton\n'));
  try {
    assert.deepEqual(await nut.listUps(s.target), [{ name: 'eaton', description: 'Rack "A"' }]);
    assert.deepEqual(await nut.listVars(s.target, 'eaton'), { 'ups.status': 'OB DISCHRG', 'battery.charge': '80' });
  } finally { s.close(); }
});

test('nut : erreurs du serveur, silence et réponse tronquée', async () => {
  for (const [reply, code] of [['ERR UNKNOWN-UPS\n', 'NOT_FOUND'], ['ERR DATA-STALE\n', 'PROTOCOL'], ['BEGIN LIST VAR x\n', 'PROTOCOL'], [null, 'TIMEOUT']]) {
    const s = await fakeNut(() => reply);
    try { await assert.rejects(nut.listVars(s.target, 'x'), { code }); } finally { s.close(); }
  }
});

test('nut : cibles et noms refusés', async () => {
  const strict = createNutConnector();
  for (const host of ['127.0.0.1', '8.8.8.8', 'nas.local']) await assert.rejects(async () => strict.listUps({ host }), { code: 'INVALID_TARGET' });
  await assert.rejects(strict.listVars({ host: '192.168.1.2' }, 'a\nLOGOUT'), { code: 'INVALID_TARGET' });
});
