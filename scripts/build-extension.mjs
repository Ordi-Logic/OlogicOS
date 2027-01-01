#!/usr/bin/env node
// Construit l'extension navigateur : extension/dist/chrome (Chrome, Edge…) et extension/dist/firefox. Sans dépendance.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { FILES, TARGETS, manifestJson } from '../extension/package.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'extension');
const base = JSON.parse(readFileSync(path.join(src, 'manifest.json'), 'utf8'));
const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));

for (const target of TARGETS) {
  const out = path.join(src, 'dist', target);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  for (const f of FILES) cpSync(path.join(src, f), path.join(out, f), { recursive: true });
  writeFileSync(path.join(out, 'manifest.json'), manifestJson(target, base, version));
  console.log(path.relative(root, out));
}
