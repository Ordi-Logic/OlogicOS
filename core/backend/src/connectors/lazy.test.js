import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { lazyDriver, lazyRequire } from './lazy.js';
import { createConnectors } from './index.js';
import { ConnectorError } from './errors.js';

const loaded = (name) => Object.keys(createRequire(import.meta.url).cache).some((k) => k.includes(`/node_modules/${name}/`));

test('lazyDriver : le chargeur n\'est appelé qu\'à l\'usage, une seule fois (mémoïsé)', async () => {
  let calls = 0;
  const d = lazyDriver('x', async () => { calls++; return { default: { v: 1 } }; });
  assert.equal(calls, 0);
  const [a, b] = await Promise.all([d(), d()]);
  assert.equal(a, b);
  assert.equal(calls, 1);
  assert.deepEqual(await d(), { v: 1 });
});

test('lazyDriver / lazyRequire : paquet absent → ConnectorError générique sans chemin ni détail', async () => {
  const d = lazyDriver('absent-pkg', () => import('absent-pkg-xyz'));
  await assert.rejects(d(), (e) => e instanceof ConnectorError && e.code === 'DRIVER' && !/node_modules|\//.test(e.message));
  assert.throws(lazyRequire('absent-pkg-xyz'), (e) => e instanceof ConnectorError && e.code === 'DRIVER' && !/node_modules|\//.test(e.message));
});

test('createConnectors : aucun pilote lourd n\'est chargé tant qu\'aucun connecteur n\'est utilisé', async () => {
  const c = createConnectors({});
  for (const pkg of ['ssh2', 'net-snmp', 'mssql', 'pg', 'pg-cursor', 'mysql2', 'dockerode']) assert.equal(loaded(pkg), false, `${pkg} chargé au démarrage`);
  await c.close();
});

test('ldapts et ssh2 (serveur SFTP) : non chargés à l\'import, chargés à l\'usage', async () => {
  const ssh = await import('../ssh-server/index.js');
  await import('../auth/external/ldap.js');
  assert.equal(loaded('ldapts'), false, 'ldapts chargé à l\'import');
  assert.equal(loaded('ssh2'), false, 'ssh2 chargé à l\'import');
  assert.ok(ssh.createSshServerService, 'export conservé');
  const api = ssh.createSshServerService().forModule({});
  assert.equal(loaded('ssh2'), false, 'ssh2 chargé par forModule');
  const pem = api.generateHostKey();
  assert.equal(loaded('ssh2'), false, 'ssh2 chargé par generateHostKey (clé construite sans lui)');
  assert.ok(api.fingerprint(pem)); // premier usage réel → chargement
  assert.equal(loaded('ssh2'), true);
});
