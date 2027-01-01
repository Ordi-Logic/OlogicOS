import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import ssh2 from 'ssh2';
import { createSshServer, generateHostKey } from './index.js';

test('seconde demande du sous-système SFTP sur la même connexion : refusée, pas laissée sans réponse', async () => {
  const server = createSshServer({ hostKeys: [generateHostKey()], authenticate: async () => ({ id: 'a' }), vfs: () => ({}) });
  const tcp = net.createServer((s) => server.handle(s));
  await new Promise((r) => tcp.listen(0, '127.0.0.1', r));
  const client = new ssh2.Client();
  try {
    await new Promise((res, rej) => { client.once('ready', res).once('error', rej).connect({ host: '127.0.0.1', port: tcp.address().port, username: 'a', password: 'p' }); });
    const open = () => new Promise((res) => client.sftp((e) => res(e ? 'refused' : 'opened')));
    assert.equal(await open(), 'opened');
    let timer;
    const second = await Promise.race([open(), new Promise((r) => { timer = setTimeout(() => r('no answer'), 2000); })]);
    clearTimeout(timer);
    assert.equal(second, 'refused');
  } finally { client.end(); server.closeAll(); tcp.close(); }
});
