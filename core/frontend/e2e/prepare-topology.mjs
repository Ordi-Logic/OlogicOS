// Prépare le répertoire de modules de l'E2E topologie : le VRAI module network-topology (copie) + une source de faits factice.
import { cp, rm, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const out = fileURLToPath(new URL('./.topology-modules', import.meta.url));
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await cp(fileURLToPath(new URL('../../../modules-pro/network-topology', import.meta.url)), `${out}/network-topology`, { recursive: true, filter: (s) => !/\.test\.(js|tsx?)$/.test(s) });
await cp(fileURLToPath(new URL('./fixtures/topology-src/fakesrc', import.meta.url)), `${out}/fakesrc`, { recursive: true });
console.log('modules topologie prêts');
