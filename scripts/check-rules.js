// Règles d'or de CLAUDE.md vérifiables mécaniquement (complète oxlint ; lancé par `npm run lint`). Les tests sont exemptés.
//  1. un module n'importe jamais un pilote brut : tout passe par `ctx` ;
//  2. aucun import en dur entre le cœur et les modules (hors `@ologicos/sdk`) ;
//  3. aucune couleur hexadécimale dans les composants (`.tsx`) : tokens `hud-*`.
// Non couvert : le texte en dur en JSX (la règle `react/jsx-no-literals` signale aussi ponctuation, unités et noms propres).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DRIVERS = new Set(['ssh2', 'net-snmp', 'mongodb', 'mssql', 'mysql2', 'pg', 'oracledb', 'dockerode']);
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"]([^'"\n]+)['"]/g;
const HEX = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/;
const SKIP = new Set(['node_modules', 'dist', 'test', 'test-results']);

const dirs = (rel) => (existsSync(path.join(ROOT, rel)) ? readdirSync(path.join(ROOT, rel), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => `${rel}/${e.name}`) : []);
function sources(rel) {
  if (!existsSync(path.join(ROOT, rel))) return [];
  return readdirSync(path.join(ROOT, rel), { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return SKIP.has(e.name) ? [] : sources(`${rel}/${e.name}`);
    return /\.(js|mjs|ts|tsx)$/.test(e.name) && !/\.test\.[a-z]+$/.test(e.name) ? [`${rel}/${e.name}`] : [];
  });
}

const editions = readdirSync(ROOT).filter((n) => /^modules(-[a-z]+)?$/.test(n));
const modules = editions.flatMap(dirs);
const modulePackages = new Set(modules.map((m) => path.join(ROOT, m, 'package.json')).filter(existsSync).map((f) => JSON.parse(readFileSync(f, 'utf8')).name));
const inModules = (rel) => /^modules(-[a-z]+)?\//.test(rel);

const errors = [];
const check = (file) => {
  const fromModule = inModules(file);
  readFileSync(path.join(ROOT, file), 'utf8').split('\n').forEach((line, i) => {
    const report = (message) => errors.push(`${file}:${i + 1}  ${message}`);
    for (const [, spec] of line.matchAll(IMPORT)) {
      const name = spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/');
      if (fromModule && DRIVERS.has(name)) report(`pilote brut « ${name} » : passer par ctx`);
      if (spec.startsWith('.')) {
        const target = path.relative(ROOT, path.resolve(ROOT, path.dirname(file), spec)).replaceAll(path.sep, '/');
        if (fromModule ? target.startsWith('core/') : inModules(target)) report(`import en dur entre cœur et module : ${spec}`);
      } else if (!fromModule && modulePackages.has(name)) report(`le cœur importe le module « ${name} »`);
    }
    if (file.endsWith('.tsx') && HEX.test(line)) report('couleur hexadécimale : utiliser un token hud-*');
  });
};

const files = [...sources('core/backend/src'), ...sources('core/frontend/src'), ...modules.flatMap((m) => [...sources(`${m}/backend`), ...sources(`${m}/ui`)])];
files.forEach(check);

if (errors.length) {
  console.error(`${errors.join('\n')}\n\n${errors.length} écart(s) aux règles d'or.`);
  process.exit(1);
}
console.log(`Règles d'or : ${files.length} fichiers vérifiés, aucun écart.`);
