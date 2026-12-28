import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { readFile } from 'node:fs/promises';

/**
 * Sert l'application web compilée (core/frontend/dist) depuis le même processus : une seule origine,
 * donc pas de CORS, cookies httpOnly en SameSite et CSP stricte (`'self'`).
 * Les routes /api, /mcp et /socket.io ne sont jamais interceptées : un chemin inconnu y reste un 404 JSON.
 * Retourne false (et ne fait rien) si le frontend n'est pas compilé.
 */
export async function registerFrontend(app, dir) {
  if (!dir || !existsSync(path.join(dir, 'index.html'))) return false;
  await app.register(fastifyStatic, {
    root: dir, wildcard: false, index: ['index.html'], preCompressed: true, // .br / .gz écrits par le build (scripts/precompress.mjs)
    setHeaders(reply, file) {
      // Fichiers hachés par Vite : immuables. Tout le reste (index.html, theme-init.js) doit se revalider.
      reply.header('cache-control', /[\\/]assets[\\/]/.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache');
    },
  });
  // Build réellement servi : une page restée ouverte le compare au sien. Sous /api : jamais mis en cache par le service worker.
  app.get('/api/build', async (_req, reply) => {
    const index = await readFile(path.join(dir, 'index.html'), 'utf8').catch(() => '');
    reply.header('cache-control', 'no-store');
    return { assets: [...index.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]) };
  });
  const API = /^\/(api|mcp|socket\.io|oauth|_ologicos|\.well-known)(\/|$|\?)/;
  app.setNotFoundHandler((req, reply) => {
    if (req.method === 'GET' && !API.test(req.url) && (req.headers.accept ?? '').includes('text/html')) {
      return reply.header('cache-control', 'no-cache').sendFile('index.html'); // routes côté client (SPA)
    }
    return reply.code(404).send({ error: 'not_found' });
  });
  return true;
}
