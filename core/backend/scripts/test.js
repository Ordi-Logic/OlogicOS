// Lance les tests du cœur et ceux rangés avec chaque module (modules*/<id>/test/ ou backend/). Un module absent n'apporte simplement aucun test.
// Avec des arguments (`npm test -w @ologicos/backend -- src/x.test.js`), seuls ceux-ci sont lancés.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const files = args.length ? args : ['src/**/*.test.js', '../../modules*/*/test/**/*.test.js', '../../modules*/*/backend/**/*.test.js']; // globs développés par Node (≥ 21)
const r = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit', cwd: fileURLToPath(new URL('..', import.meta.url)) });
process.exit(r.status ?? 1);
