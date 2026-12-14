import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { Plugin } from 'vite';

const STATIC = ['/', '/index.html', '/manifest.webmanifest', '/theme-init.js', '/logo-ologicos.svg', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png'];

function walk(dir: string, base = ''): string[] {
  return readdirSync(dir).flatMap((n) => {
    const rel = `${base}/${n}`;
    return statSync(path.join(dir, n)).isDirectory() ? walk(path.join(dir, n), rel) : [rel];
  });
}

/** Injecte dans `dist/sw.js` la version (hash du contenu) et la liste des assets de l'app shell à précacher (jamais d'API). */
export function ologicosPwa(): Plugin {
  let outDir = 'dist';
  return {
    name: 'ologicos-pwa-sw',
    apply: 'build',
    configResolved(c) { outDir = path.resolve(c.root, c.build.outDir); },
    closeBundle() {
      const swPath = path.join(outDir, 'sw.js');
      let src: string;
      try { src = readFileSync(swPath, 'utf8'); } catch { return; }
      const assets = walk(path.join(outDir, 'assets')).map((f) => `/assets${f}`).filter((f) => !f.endsWith('.map'));
      const list = [...new Set([...STATIC, ...assets])];
      const version = createHash('sha256').update(list.join('|')).update(assets.map((a) => statSync(path.join(outDir, a)).size).join(',')).digest('hex').slice(0, 12);
      writeFileSync(swPath, src.replace("'__VERSION__'", JSON.stringify(version)).replace("'__PRECACHE__'", JSON.stringify(list)));
    },
  };
}
