// Après `vite build` : écrit les variantes .br et .gz des fichiers de `dist/assets`, servies telles quelles par le backend
// (`preCompressed`). Seuls les fichiers hachés sont concernés : leur contenu ne change jamais sous le même nom.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import path from 'node:path';
import zlib from 'node:zlib';

const assets = path.join(path.dirname(fileURLToPath(import.meta.url)), '../dist/assets');
const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

for (const name of await readdir(assets, { recursive: true })) {
  if (!/\.(js|css|svg|json)$/.test(name)) continue;
  const file = path.join(assets, name);
  const data = await readFile(file);
  if (data.length < 1024) continue;
  const [br, gz] = await Promise.all([
    brotli(data, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 10, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: data.length } }),
    gzip(data, { level: 9 }),
  ]);
  await Promise.all([writeFile(`${file}.br`, br), writeFile(`${file}.gz`, gz)]);
}
