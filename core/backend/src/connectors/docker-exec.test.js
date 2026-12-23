// `exec` du connecteur Docker face à un faux dockerode : enveloppe `head -c` pour l'entrée standard, démultiplexage, code de sortie.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { createDockerConnector } from './docker.js';

const frame = (stream, text) => { const h = Buffer.alloc(8); h[0] = stream; h.writeUInt32BE(Buffer.byteLength(text), 4); return Buffer.concat([h, Buffer.from(text)]); };

function fake({ hang = false } = {}) {
  const seen = { written: [] };
  const dockerFactory = () => ({ getContainer: () => ({ exec: async (spec) => {
    seen.spec = spec;
    const stream = new PassThrough();
    stream.write = (b) => { seen.written.push(Buffer.from(b)); return true; };
    return {
      start: async () => { if (!hang) setImmediate(() => { stream.push(frame(1, 'ok\n')); stream.push(frame(2, 'attention\n')); stream.push(null); }); return stream; },
      inspect: async () => ({ ExitCode: 3 }),
    };
  } }) });
  const connector = createDockerConnector({ dockerFactory, allowedSockets: ['/var/run/docker.sock'] });
  return { seen, client: connector.client({ connectionType: 'local-socket', socketPath: '/var/run/docker.sock' }), connector };
}

test('exec : sortie séparée, code de sortie, entrée standard de taille connue', async () => {
  const { seen, client, connector } = fake();
  const r = await client.exec('app', { cmd: ['bash', '-c', 'cat'], stdin: 'bonjour', user: 'node' });
  assert.deepEqual(r, { code: 3, stdout: 'ok\n', stderr: 'attention\n' });
  assert.deepEqual(seen.spec.Cmd.slice(3), ['ol-exec', '7', 'bash', '-c', 'cat']);
  assert.equal(Buffer.concat(seen.written).toString(), 'bonjour');
  assert.equal(seen.spec.User, 'node');
  await connector.close();
});

test('exec : commande ou utilisateur invalides refusés, délai borné', async () => {
  const { client, connector } = fake({ hang: true });
  await assert.rejects(client.exec('app', { cmd: 'ls' }), { code: 'INVALID_TARGET' });
  await assert.rejects(client.exec('app', { cmd: ['ls'], user: 'a b' }), { code: 'INVALID_TARGET' });
  await assert.rejects(client.exec('app', { cmd: ['ls'], timeoutMs: 20 }), { code: 'TIMEOUT' });
  await connector.close();
});
