// E2E du module REEL web-server : un site publie un dossier local via une instance file-manager, vrai navigateur, vrai backend.
import net from 'node:net';
import http from 'node:http';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { openApp } from './helpers';

const BACKEND = 'http://127.0.0.1:3101';

async function freePort(): Promise<number> {
  const s = net.createServer().listen(0, '127.0.0.1');
  await new Promise((r) => s.once('listening', r));
  const p = (s.address() as net.AddressInfo).port;
  await new Promise((r) => s.close(r));
  return p;
}

/** GET brut avec en-tête Host libre (le client de Playwright ne l'autorise pas toujours). */
function get(port: number, p: string, host: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, headers: { host, ...headers } }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('web-server : site publié, page par défaut, routage Host, 404, traversée refusée, auth Basic, espace de travail', async ({ page, request }) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'olo-e2e-web-'));
  const ids: string[] = [];
  const login = await request.post(`${BACKEND}/api/auth/login`, { data: { email: 'admin@example.com', password: 'e2e-password-1' } });
  const headers = { authorization: `Bearer ${(await login.json()).accessToken}` };
  try {
    await writeFile(path.join(dir, 'index.html'), '<h1>bonjour e2e</h1>');
    await writeFile(path.join(dir, 'a.txt'), 'contenu a');
    await mkdir(path.join(dir, 'prive'));
    await writeFile(path.join(dir, 'prive', 'secret.txt'), 'secret');
    await writeFile(path.join(dir, '.env'), 'TOKEN=1');

    const fm = await request.post(`${BACKEND}/api/instances`, { headers, data: { moduleId: 'file-manager', name: 'Docs', config: { transport: 'local', basePath: dir, serveAccess: 'read' } } });
    expect(fm.status(), await fm.text()).toBe(201);
    const fmId = (await fm.json()).id as string;
    ids.push(fmId);

    const port = await freePort();
    const ws = await request.post(`${BACKEND}/api/instances`, {
      headers,
      data: { moduleId: 'web-server', name: 'Site e2e', config: { hosts: 'site-a.test', httpPort: port, bindAddress: '127.0.0.1', source: `file-manager:${fmId}`, rootPath: '/', indexFiles: 'index.html' } },
    });
    expect(ws.status(), await ws.text()).toBe(201);
    const wsId = (await ws.json()).id as string;
    ids.push(wsId);

    const apply = await request.post(`${BACKEND}/api/modules/web-server/instances/${wsId}/apply`, { headers });
    expect(apply.status(), await apply.text()).toBeLessThan(300);

    // Page par défaut, fichier, routage par Host, inconnu, traversée, dotfile.
    const root = await get(port, '/', 'site-a.test');
    expect(root.status).toBe(200);
    expect(root.body).toContain('bonjour e2e');
    expect((await get(port, '/a.txt', 'site-a.test')).body).toBe('contenu a');
    expect((await get(port, '/absent.txt', 'site-a.test')).status).toBe(404);
    expect((await get(port, '/%2e%2e/etc/passwd', 'site-a.test')).status).toBeGreaterThanOrEqual(400);
    expect((await get(port, '/.env', 'site-a.test')).status).toBeGreaterThanOrEqual(403);

    // Espace de travail dans le navigateur.
    await page.goto('/');
    await page.getByLabel('Adresse e-mail').fill('admin@example.com');
    await page.getByLabel('Mot de passe').fill('e2e-password-1');
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await openApp(page, 'web-server');
    await expect(page.getByTestId('web-status')).toBeVisible();
    await expect(page.getByTestId('web-status')).toContainText(String(port));
    await page.getByRole('tab', { name: 'Journal d\'accès' }).click();
    await expect(page.getByTestId('web-log')).toBeVisible();
    await page.getByRole('tab', { name: 'Trafic' }).click();
    await expect(page.getByTestId('web-traffic')).toBeVisible();

    // Auth Basic : un compte, puis refus sans identifiants et accès avec.
    const user = await request.put(`${BACKEND}/api/modules/web-server/instances/${wsId}/users/alice`, { headers, data: { password: 'motdepasse-e2e-1' } });
    expect(user.status(), await user.text()).toBeLessThan(300);
    const upd = await request.patch(`${BACKEND}/api/instances/${wsId}`, { headers, data: { config: { hosts: 'site-a.test', httpPort: port, bindAddress: '127.0.0.1', source: `file-manager:${fmId}`, rootPath: '/', indexFiles: 'index.html', authBasic: true } } });
    expect(upd.status(), await upd.text()).toBeLessThan(300);
    await request.post(`${BACKEND}/api/modules/web-server/instances/${wsId}/apply`, { headers });
    expect((await get(port, '/a.txt', 'site-a.test')).status).toBe(401);
    const ok = await get(port, '/a.txt', 'site-a.test', { authorization: `Basic ${Buffer.from('alice:motdepasse-e2e-1').toString('base64')}` });
    expect(ok.status).toBe(200);
    expect((await get(port, '/a.txt', 'site-a.test', { authorization: `Basic ${Buffer.from('alice:mauvais').toString('base64')}` })).status).toBe(401);
  } finally {
    for (const id of ids.reverse()) await request.delete(`${BACKEND}/api/instances/${id}`, { headers });
    await rm(dir, { recursive: true, force: true });
  }
});
