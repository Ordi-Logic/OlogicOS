// E2E du module REEL file-manager : deux dossiers temporaires servis comme stockages « local », vrai navigateur, vrai backend.
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { openApp } from './helpers';

const BACKEND = 'http://127.0.0.1:3101';
const MCP_KEY = 'e2e-mcp-root-key-0123456789-abc';

async function callTool(name: string, args: Record<string, unknown>) {
  const client = new Client({ name: 'e2e', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${BACKEND}/mcp`), { requestInit: { headers: { authorization: `Bearer ${MCP_KEY}` } } }));
  try {
    const r = await client.callTool({ name, arguments: args });
    return { isError: !!r.isError, text: JSON.stringify(r.content) };
  } finally { await client.close(); }
}

async function select(page: Page, name: string) {
  await page.locator(`[data-testid="fm-row"][data-name="${name}"] input[type="checkbox"]`).check();
}

test('file-manager : une connexion pleine largeur, split optionnel, opérations et transfert entre stockages', async ({ page, request }) => {
  const a = await mkdtemp(path.join(os.tmpdir(), 'olo-e2e-a-'));
  const b = await mkdtemp(path.join(os.tmpdir(), 'olo-e2e-b-'));
  const ids: string[] = [];
  const login = await request.post(`${BACKEND}/api/auth/login`, { data: { email: 'admin@example.com', password: 'e2e-password-1' } });
  let headers = { authorization: `Bearer ${(await login.json()).accessToken}` };
  try {
    await writeFile(path.join(a, 'existant.txt'), 'déjà là');
    await mkdir(path.join(a, 'photos'));
    for (const [name, basePath] of [['Alpha', a], ['Bravo', b]]) {
      const r = await request.post(`${BACKEND}/api/instances`, { headers, data: { moduleId: 'file-manager', name, config: { transport: 'local', basePath } } });
      expect(r.status(), await r.text()).toBe(201);
      ids.push((await r.json()).id);
    }

    await page.goto('/');
    await page.getByLabel('Adresse e-mail').fill('admin@example.com');
    await page.getByLabel('Mot de passe').fill('e2e-password-1');
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await openApp(page, 'file-manager');
    const ws = page.getByTestId('fm-workspace');
    await expect(ws).toBeVisible();

    // Une seule connexion, sur toute la zone de travail.
    await ws.locator(`[data-ref="file-manager:${ids[0]}"]`).click();
    await expect(page.getByTestId('fm-pane')).toHaveCount(1);
    await expect(page.locator('[data-testid="fm-row"][data-name="existant.txt"]')).toBeVisible();

    // Nouveau dossier.
    await page.getByTestId('fm-mkdir').click();
    await page.getByTestId('fm-name-input').fill('rapports');
    await page.getByTestId('fm-name-submit').click();
    await expect(page.locator('[data-testid="fm-row"][data-name="rapports"]')).toBeVisible();

    // Téléversement.
    await page.getByTestId('fm-file-input').setInputFiles({ name: 'envoi.txt', mimeType: 'text/plain', buffer: Buffer.from('contenu téléversé') });
    await expect(page.locator('[data-testid="fm-row"][data-name="envoi.txt"]')).toBeVisible();
    expect(await readFile(path.join(a, 'envoi.txt'), 'utf8')).toBe('contenu téléversé');

    // Même nom : remplacement sur confirmation seulement.
    await page.getByTestId('fm-file-input').setInputFiles({ name: 'envoi.txt', mimeType: 'text/plain', buffer: Buffer.from('v2') });
    await page.getByTestId('fm-confirm').click();
    await expect.poll(() => readFile(path.join(a, 'envoi.txt'), 'utf8')).toBe('v2');

    // Renommage.
    await select(page, 'envoi.txt');
    await page.getByTestId('fm-rename').click();
    await page.getByTestId('fm-name-input').fill('renommé.txt');
    await page.getByTestId('fm-name-submit').click();
    await expect(page.locator('[data-testid="fm-row"][data-name="renommé.txt"]')).toBeVisible();

    // Téléchargement par ticket.
    await select(page, 'renommé.txt');
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('fm-download').click()]);
    expect(await readFile(await download.path(), 'utf8')).toBe('v2');

    // Sans split : « Copier vers… » atteint quand même l'autre stockage.
    await page.getByTestId('fm-copy').click();
    await page.getByTestId('fm-dest-storage').selectOption(`file-manager:${ids[1]}`);
    await page.getByTestId('fm-transfer-submit').click();
    await expect.poll(() => readdir(b)).toEqual(['renommé.txt']);

    // Split : second panneau avec sa propre source, déplacement d'un panneau à l'autre.
    await page.getByTestId('fm-split').click();
    await expect(page.getByTestId('fm-pane-empty')).toBeVisible();
    await ws.locator(`[data-ref="file-manager:${ids[1]}"]`).click();
    await expect(page.getByTestId('fm-pane')).toHaveCount(2);
    const left = page.getByTestId('fm-pane').first();
    await left.locator('[data-testid="fm-row"][data-name="existant.txt"] input[type="checkbox"]').check();
    if (process.env.FM_SCREENSHOT) await page.screenshot({ path: process.env.FM_SCREENSHOT });
    await left.getByTestId('fm-move').click();
    await expect(page.getByTestId('fm-dest-storage')).toHaveValue(`file-manager:${ids[1]}`);
    await page.getByTestId('fm-transfer-submit').click();
    await expect.poll(async () => (await readdir(b)).sort()).toEqual(['existant.txt', 'renommé.txt']);
    await expect.poll(() => readdir(a)).not.toContain('existant.txt');

    // Fermer le split rend toute la zone au premier panneau.
    await page.getByTestId('fm-split').click();
    await expect(page.getByTestId('fm-pane')).toHaveCount(1);

    // Effacer.
    await ws.locator(`[data-ref="file-manager:${ids[0]}"]`).click();
    await select(page, 'photos');
    await page.getByTestId('fm-delete').click();
    await page.getByTestId('fm-confirm').click();
    await expect.poll(async () => (await readdir(a)).sort()).toEqual(['rapports', 'renommé.txt']);

    // MCP : rien n'est visible de l'IA tant que le droit n'est pas ouvert, puis lecture seule.
    const storage = `file-manager:${ids[0]}`;
    expect((await callTool('file_manager_list_storages', {})).text).not.toContain('Alpha');
    expect((await callTool('file_manager_list', { storage })).isError).toBe(true);
    const fresh = await request.post(`${BACKEND}/api/auth/login`, { data: { email: 'admin@example.com', password: 'e2e-password-1' } });
    headers = { authorization: `Bearer ${(await fresh.json()).accessToken}` };
    expect((await request.patch(`${BACKEND}/api/instances/${ids[0]}`, { headers, data: { config: { aiAccess: 'read' } } })).status()).toBe(200);
    expect((await callTool('file_manager_list_storages', {})).text).toContain('Alpha');
    expect((await callTool('file_manager_read_text', { storage, path: 'renommé.txt' })).text).toContain('v2');
    const denied = await callTool('file_manager_write_text', { storage, path: 'ia.txt', content: 'non' });
    expect(denied.isError).toBe(true);
    expect(denied.text).toContain('READ_ONLY');
    expect(await readdir(a)).not.toContain('ia.txt');
  } finally {
    const again = await request.post(`${BACKEND}/api/auth/login`, { data: { email: 'admin@example.com', password: 'e2e-password-1' } });
    headers = { authorization: `Bearer ${(await again.json()).accessToken}` };
    for (const id of ids) await request.delete(`${BACKEND}/api/instances/${id}`, { headers });
    await rm(a, { recursive: true, force: true });
    await rm(b, { recursive: true, force: true });
  }
});
