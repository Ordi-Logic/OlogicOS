#!/usr/bin/env node
// Construit l'extension navigateur : extension/dist/chrome (Chrome, Edge…) et extension/dist/firefox. Sans dépendance.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'extension');
const FILES = ['background.js', 'capture.js', 'lib.js', 'options.html', 'options.js', 'page.js', 'popup.html', 'popup.js', 'style.css', '_locales', 'icons'];

export function manifestFor(target, base, version) {
  const manifest = { ...base, version };
  if (target === 'firefox') {
    manifest.background = { scripts: ['background.js'], type: 'module' };
    manifest.browser_specific_settings = { gecko: { id: 'vault@ologicos.app', strict_min_version: '128.0' } };
  }
  return manifest;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const base = JSON.parse(readFileSync(path.join(src, 'manifest.json'), 'utf8'));
  const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  for (const target of ['chrome', 'firefox']) {
    const out = path.join(src, 'dist', target);
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    for (const f of FILES) cpSync(path.join(src, f), path.join(out, f), { recursive: true });
    writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify(manifestFor(target, base, version), null, 2)}\n`);
    console.log(path.relative(root, out));
  }
}
