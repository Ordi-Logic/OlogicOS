import test from 'node:test';
import assert from 'node:assert/strict';
import { checkServerDir } from './backup.js';

test('checkServerDir : chemins absolus uniquement, sans ..', () => {
  assert.equal(checkServerDir('C:\\Backups\\'), 'C:\\Backups');
  assert.equal(checkServerDir('/var/opt/mssql/backup/'), '/var/opt/mssql/backup');
  assert.equal(checkServerDir('\\\\nas\\share'), '\\\\nas\\share');
  for (const bad of ['', 'rel/dir', 'C:\\a\\..\\b', '/a/../b', '/a\0b', '/' + 'x'.repeat(250)]) assert.throws(() => checkServerDir(bad), { code: 'invalid_input' });
});
