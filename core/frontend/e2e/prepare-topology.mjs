// Prépare le répertoire de modules de l'E2E topologie : le VRAI module network-topology (copie) + une source de faits factice.
import { cp, rm, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const out = fileURLToPath(new URL('./.topology-modules', import.meta.url));
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
// modules-pro est un sous-module git : sans lui, la spec s'ignore.
const real = fileURLToPath(new URL('../../../modules-pro/network-topology', import.meta.url));
if (existsSync(`${real}/module.json`)) await cp(real, `${out}/network-topology`, { recursive: true, filter: (s) => !/\.test\.(js|tsx?)$/.test(s) });
await cp(fileURLToPath(new URL('./fixtures/topology-src/fakesrc', import.meta.url)), `${out}/fakesrc`, { recursive: true });
console.log('modules topologie prêts');
