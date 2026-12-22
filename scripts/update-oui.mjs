#!/usr/bin/env node
// Régénère modules-homelab/network-scanner/backend/oui-data.json depuis les registres IEEE (MA-L, MA-M, MA-S).
// Usage : node scripts/update-oui.mjs [dossier-de-csv-locaux]   (sans argument : téléchargement)
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseIeeeCsv, REGISTRIES } from '../modules-homelab/network-scanner/backend/oui-parse.js';

const FILES = { l: 'oui.csv', m: 'mam.csv', s: 'oui36.csv' };
const dir = process.argv[2];
const out = {};
for (const [kind, reg] of Object.entries(REGISTRIES)) {
  const text = dir ? await readFile(join(dir, FILES[kind]), 'utf8') : await (async () => { const r = await fetch(reg.url, { signal: AbortSignal.timeout(60_000) }); if (!r.ok) throw new Error(`${reg.url} : HTTP ${r.status}`); return r.text(); })();
  out[kind] = parseIeeeCsv(text, kind);
  console.log(`${kind.toUpperCase()} : ${Object.keys(out[kind]).length} entrées`);
}
const target = fileURLToPath(new URL('../modules-homelab/network-scanner/backend/oui-data.json', import.meta.url));
await writeFile(target, JSON.stringify(out));
console.log(`écrit : ${target}`);
