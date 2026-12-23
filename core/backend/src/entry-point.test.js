import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isEntryPoint } from './server.js';

test('isEntryPoint : chemin à encoder dans l’URL (espace, #), comme un chemin Windows', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'ologicos entry #')));
  try {
    const file = join(dir, 'server.js');
    await writeFile(file, '');
    assert.equal(isEntryPoint(pathToFileURL(file).href, file), true);
    assert.equal(isEntryPoint(pathToFileURL(join(dir, 'autre.js')).href, file), false);
    assert.equal(isEntryPoint(pathToFileURL(file).href, undefined), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
