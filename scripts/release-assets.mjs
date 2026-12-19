// Génère les assets exigés par l'updater : OlogicOS-<version>.tar.gz + SHA256SUMS.
// Usage : npm run release:assets [-- [<version>] [--out <dossier>]]   (défaut : version de package.json, dossier release-assets/)
// Le tag v<version> doit exister (git archive). Les releases GitHub étant immuables, joindre ces fichiers dès la création :
//   gh release create v<version> --draft --verify-tag --notes-file notes.md release-assets/*  puis  gh release edit v<version> --draft=false
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEMVER = /^\d+\.\d+\.\d+$/; // même rigueur que l'updater : pas de pré-version

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const outDir = path.resolve(root, outIdx >= 0 ? (args.splice(outIdx, 2)[1] ?? '') : 'release-assets');
const version = args[0] ?? JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version;
if (!SEMVER.test(version) || !outDir || outDir === root) {
  console.error('Version SemVer X.Y.Z et dossier de sortie valides requis.');
  process.exit(1);
}

const tag = `v${version}`;
const name = `OlogicOS-${version}.tar.gz`;
try {
  await run('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`], { cwd: root });
} catch {
  console.error(`Le tag ${tag} n'existe pas : le créer (et le pousser) avant de générer les assets.`);
  process.exit(1);
}

await mkdir(outDir, { recursive: true });
const archive = path.join(outDir, name);
await run('git', ['archive', '--format=tar.gz', `--prefix=OlogicOS-${version}/`, '-o', archive, tag], { cwd: root });

const hash = createHash('sha256');
for await (const chunk of createReadStream(archive)) hash.update(chunk);
const sha256 = hash.digest('hex');
await writeFile(path.join(outDir, 'SHA256SUMS'), `${sha256}  ${name}\n`);
console.log(`${name}\nSHA256SUMS  ${sha256}\n→ ${outDir}`);
