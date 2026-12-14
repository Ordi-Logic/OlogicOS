// Génère les icônes PNG de la PWA depuis les SVG de public/icons (outil de développement : les PNG sont versionnés).
// Usage : node scripts/gen-icons.mjs
import { chromium } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('../public/icons/', import.meta.url));
const jobs = [
  ['icon.svg', 'icon-192.png', 192],
  ['icon.svg', 'icon-512.png', 512],
  ['icon-maskable.svg', 'icon-maskable-512.png', 512],
  ['icon-maskable.svg', 'apple-touch-icon.png', 180], // iOS applique lui-même ses coins arrondis : fond plein
];
const browser = await chromium.launch();
for (const [src, out, size] of jobs) {
  const svg = await readFile(dir + src, 'utf8');
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<style>html,body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  await writeFile(dir + out, await page.screenshot({ type: 'png', omitBackground: true }));
  await page.close();
}
await browser.close();
