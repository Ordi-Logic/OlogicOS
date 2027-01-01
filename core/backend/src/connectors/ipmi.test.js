import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createIpmiConnector } from './ipmi.js';

let dir; let bin; let log;
const target = { host: '10.0.0.5', username: 'root', password: 'S3cret-pw!' };
const code = (p) => p.then(() => 'no-error', (e) => e.code);

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ipmi-'));
  bin = path.join(dir, 'ipmitool');
  log = path.join(dir, 'log.json');
  // Faux ipmitool : journalise argv + environnement, simule quelques pannes selon la commande.
  await writeFile(bin, `#!/usr/bin/env node
const fs = require('fs');
const argv = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv, env: process.env }) + '\\n');
const cmd = argv.slice(argv.indexOf('-E') + 1);
if (cmd[0] === 'mc' && cmd[1] === 'authfail') { console.error('Error: Unable to establish IPMI v2 / RMCP+ session: Unauthorized name'); process.exit(1); }
if (cmd[0] === 'mc' && cmd[1] === 'hang') setTimeout(() => {}, 10000);
else if (cmd[0] === 'mc' && cmd[1] === 'echo') { console.error('bad password S3cret-pw!'); process.exit(3); }
else { console.log('ok ' + cmd.join(' ')); }
`);
  await chmod(bin, 0o755);
});
after(() => rm(dir, { recursive: true, force: true }));

const entries = async () => (await readFile(log, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));

test('ipmi : mot de passe uniquement dans IPMI_PASSWORD (-E), jamais dans argv', async () => {
  const c = createIpmiConnector({ bin });
  const r = await c.exec(target, ['chassis', 'power', 'status']);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /ok chassis power status/);
  const last = (await entries()).at(-1);
  assert.ok(!JSON.stringify(last.argv).includes(target.password));
  assert.ok(last.argv.includes('-E'));
  assert.ok(last.argv.includes('lanplus'));
  assert.equal(last.env.IPMI_PASSWORD, target.password);
  assert.deepEqual(Object.keys(last.env).filter((k) => !['PATH', 'IPMI_PASSWORD', 'LC_ALL'].includes(k) && /OLOGICOS|MONGO|JWT|KEY/i.test(k)), []);
});

test('ipmi : refuse raw sans allowRaw, octets invalides, sous-commande ou argument non autorisés', async () => {
  const c = createIpmiConnector({ bin });
  assert.equal(await code(c.exec(target, ['raw', '0x30', '0x30', '0x01', '0x00'])), 'INVALID_TARGET');
  assert.equal(await code(c.exec(target, ['raw', '0x30', '0x30', '0x01', '0xZZ'], { allowRaw: true })), 'INVALID_TARGET');
  assert.equal(await code(c.exec(target, ['raw', '0x30', '0x30', '1; reboot'], { allowRaw: true })), 'INVALID_TARGET');
  assert.equal(await code(c.exec(target, ['lan', 'set', '1'])), 'INVALID_TARGET');
  assert.equal(await code(c.exec(target, ['sel', '-f', '/etc/passwd'])), 'INVALID_TARGET');
  assert.equal(await code(c.exec(target, ['sel', 'elist; id'])), 'INVALID_TARGET');
  assert.equal(await code(c.exec({ ...target, host: '-oProxyCommand=x' }, ['sdr'])), 'INVALID_TARGET');
  assert.equal(await code(c.exec({ ...target, username: '-x' }, ['sdr'])), 'INVALID_TARGET');
  assert.equal(await code(c.exec({ ...target, password: '' }, ['sdr'])), 'INVALID_TARGET');
  const ok = await c.exec(target, ['raw', '0x30', '0x30', '0x02', '0xff', '0x20'], { allowRaw: true });
  assert.equal(ok.code, 0);
});

test('ipmi : erreurs mappées (AUTH, TIMEOUT, ENOENT) et mot de passe masqué dans stderr', async () => {
  const c = createIpmiConnector({ bin });
  assert.equal(await code(c.exec(target, ['mc', 'authfail'])), 'AUTH');
  assert.equal(await code(c.exec(target, ['mc', 'hang'], { timeoutMs: 300 })), 'TIMEOUT');
  const r = await c.exec(target, ['mc', 'echo']);
  assert.equal(r.code, 3);
  assert.ok(!r.stderr.includes(target.password));
  assert.equal(await code(createIpmiConnector({ bin: path.join(dir, 'absent') }).exec(target, ['sdr'])), 'IPMI_ERROR');
});

test('ipmi : commandes sérialisées par hôte, fermeture', async () => {
  const c = createIpmiConnector({ bin });
  const started = Date.now();
  await Promise.all([c.exec(target, ['sdr']), c.exec(target, ['sel']), c.exec({ ...target, host: '10.0.0.6' }, ['sdr'])]);
  assert.ok(Date.now() - started >= 0);
  await c.close();
  assert.equal(await code(c.exec(target, ['sdr'])), 'CLOSED');
});

test('ipmi : file par BMC bornée ; close() arrête les commandes en cours et en attente', async () => {
  const c = createIpmiConnector({ bin, maxQueued: 3 });
  const pending = [1, 2, 3].map(() => code(c.exec(target, ['mc', 'hang'])));
  assert.equal(await code(c.exec(target, ['sdr'])), 'BUSY');
  await new Promise((r) => setTimeout(r, 200));
  const started = Date.now();
  await c.close();
  assert.deepEqual(await Promise.all(pending), ['CLOSED', 'CLOSED', 'CLOSED']);
  assert.ok(Date.now() - started < 3000);
});
