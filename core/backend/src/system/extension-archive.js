// ZIP de l'extension navigateur, assemblé à la demande depuis `extension/` : toujours à la version du serveur.
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { FILES, manifestJson } from '../../../../extension/package.js';
import { ROOT_DIR } from '../bootstrap/paths.js';
import { zip } from './zip.js';

const dir = path.join(ROOT_DIR, 'extension');

async function entriesOf(name) {
  try {
    const children = await readdir(path.join(dir, name), { withFileTypes: true });
    return (await Promise.all(children.map((c) => entriesOf(`${name}/${c.name}`)))).flat();
  } catch (e) {
    if (e.code !== 'ENOTDIR') throw e;
    return [{ name, data: await readFile(path.join(dir, name)) }];
  }
}

export async function extensionArchive(target, version) {
  const base = JSON.parse(await readFile(path.join(dir, 'manifest.json'), 'utf8'));
  const files = (await Promise.all(FILES.map(entriesOf))).flat();
  return zip([{ name: 'manifest.json', data: manifestJson(target, base, version) }, ...files]);
}
