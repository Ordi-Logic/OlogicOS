import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { installProcessGuard, describeError } from './process-guard.js';

const tick = () => new Promise((r) => setImmediate(r));
function setup(opts = {}) {
  const proc = new EventEmitter();
  const exits = []; const logs = [];
  const guard = installProcessGuard({ proc, exit: (c) => exits.push(c), log: { info: (m) => logs.push(m), error: (m) => logs.push(m) }, ...opts });
  return { proc, exits, logs, guard };
}

test('SIGTERM : ferme le serveur une seule fois puis quitte avec 0', async () => {
  const { proc, exits, guard } = setup();
  let closed = 0;
  guard.attach({ close: async () => { closed++; } });
  proc.emit('SIGTERM'); proc.emit('SIGINT');
  await tick(); await tick();
  assert.equal(closed, 1);
  assert.deepEqual(exits, [0]);
});

test('signal avant la fin du démarrage : quitte sans attendre', async () => {
  const { proc, exits } = setup();
  proc.emit('SIGTERM');
  await tick(); await tick();
  assert.deepEqual(exits, [0]);
});

test('fermeture bloquée : fin forcée après le délai', async () => {
  const { proc, exits, guard } = setup({ timeoutMs: 10 });
  guard.attach({ close: () => new Promise(() => {}) });
  proc.emit('SIGTERM');
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(exits, [1]);
});

test('signals: false : les signaux restent au rôle', () => {
  const { proc } = setup({ signals: false });
  assert.equal(proc.listenerCount('SIGTERM'), 0);
  assert.equal(proc.listenerCount('unhandledRejection'), 1);
});

test('exception non interceptée : ferme puis quitte avec 1', async () => {
  const { proc, exits, guard } = setup();
  let closed = false;
  guard.attach({ close: async () => { closed = true; } });
  proc.emit('uncaughtException', new Error('x'));
  await tick(); await tick();
  assert.equal(closed, true);
  assert.deepEqual(exits, [1]);
});

test('les journaux ne reprennent jamais le message d\'erreur', () => {
  const text = describeError(Object.assign(new Error('mongodb://u:motdepasse@h/db'), { code: 'AUTH' }));
  assert.doesNotMatch(text, /motdepasse/);
  assert.match(text, /^Error \(AUTH\)\n\s+at /);
  assert.equal(describeError('motdepasse'), 'string');
});

test('vrai processus : un rejet non géré ne l\'arrête pas', () => {
  const url = new URL('./process-guard.js', import.meta.url).href;
  const code = `import { installProcessGuard } from ${JSON.stringify(url)};
    installProcessGuard({ log: { error: () => {} } });
    Promise.reject(new Error('boum'));
    setTimeout(() => { console.log('vivant'); process.exit(0); }, 50);`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 10_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /vivant/);
});
