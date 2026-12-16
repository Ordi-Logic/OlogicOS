// Sous systemd, un processus « détaché » reste dans le cgroup du service et meurt avec lui : le chien de garde doit en sortir.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { watchdogStrategy } from './watchdog.js';

const runner = ({ systemdRun = true, killMode = 'control-group' }) => async (bin) => {
  if (bin === 'systemd-run') { if (!systemdRun) throw new Error('Access denied'); return { stdout: '' }; }
  if (bin === 'systemctl') return { stdout: `${killMode}\n` };
  throw new Error(bin);
};
const pick = (o, { env = { INVOCATION_ID: 'abc' }, restartMode = 'exit' } = {}) =>
  watchdogStrategy({ env, restartMode, run: runner(o), readCgroup: async () => '0::/system.slice/ologicos.service\n' });

test('hors systemd : processus détaché', async () => {
  assert.equal(await pick({}, { env: {} }), 'detached');
});
test('PM2 : processus détaché', async () => {
  assert.equal(await pick({}, { restartMode: 'pm2' }), 'detached');
});
test('systemd avec systemd-run utilisable : unité transitoire', async () => {
  assert.equal(await pick({}), 'systemd-run');
});
test('systemd sans systemd-run mais KillMode=process : processus détaché', async () => {
  assert.equal(await pick({ systemdRun: false, killMode: 'process' }), 'detached');
});
test('systemd, KillMode par défaut et pas de systemd-run : refus', async () => {
  await assert.rejects(pick({ systemdRun: false }), (e) => e.code === 'WATCHDOG_UNAVAILABLE');
});
