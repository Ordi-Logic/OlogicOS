// Génère les logos et icônes (web, PWA, Android) depuis brand/logo-master.png (outil de développement : les PNG sont versionnés).
// Usage : node scripts/gen-icons.mjs
import { chromium } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const BACKGROUND = '#090d16'; // identique à theme_color (manifeste) et brand_background (Android)
// [sortie, taille en px, part occupée par le logo, fond plein]
const jobs = [
  ['public/logo-ologicos.png', 256, 1, false],
  ['public/icons/icon-192.png', 192, 0.9, true],
  ['public/icons/icon-512.png', 512, 0.9, true],
  ['public/icons/icon-maskable-512.png', 512, 0.76, true], // zone sûre « maskable » : cercle de 80 %
  ['public/icons/apple-touch-icon.png', 180, 0.84, true], // iOS applique lui-même ses coins arrondis : fond plein
  ['../../android/app/src/main/res/drawable-nodpi/ic_foreground.png', 512, 0.58, false], // icône adaptative : zone sûre 66/108
];
const master = `data:image/png;base64,${(await readFile(root + 'brand/logo-master.png')).toString('base64')}`;
const browser = await chromium.launch();
for (const [out, size, ratio, filled] of jobs) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  const side = Math.round(size * ratio);
  await page.setContent(`<style>html,body{margin:0;height:100%;background:${filled ? BACKGROUND : 'transparent'}}body{display:grid;place-items:center}</style><img src="${master}" width="${side}" height="${side}">`);
  await page.locator('img').evaluate((img) => img.decode());
  await writeFile(root + out, await page.screenshot({ type: 'png', omitBackground: !filled }));
  await page.close();
}
await browser.close();
