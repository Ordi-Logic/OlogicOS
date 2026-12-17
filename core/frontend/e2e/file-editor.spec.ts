// E2E du module REEL file-editor, ouvert depuis le gestionnaire de fichiers : vrai navigateur, vrai backend, vrais fichiers.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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

const row = (page: Page, name: string) => page.locator(`[data-testid="fm-row"][data-name="${name}"]`);
const code = (page: Page) => page.locator('[data-testid="fe-code"] .cm-content:visible');

test('file-editor : ouverture depuis le gestionnaire, onglets, coloration, sauvegarde, conflit, MCP', async ({ page, request }) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'olo-e2e-ed-'));
  let id = '';
  const auth = async () => {
    const login = await request.post(`${BACKEND}/api/auth/login`, { data: { email: 'admin@example.com', password: 'e2e-password-1' } });
    return { authorization: `Bearer ${(await login.json()).accessToken}` };
  };
  const disk = (name: string) => readFile(path.join(dir, name), 'utf8');
  try {
    await writeFile(path.join(dir, 'conf.json'), '{"port":80}');
    await writeFile(path.join(dir, 'compose.yml'), 'services:\r\n  web:\r\n    image: nginx\r\n');
    await writeFile(path.join(dir, 'photo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
    const created = await request.post(`${BACKEND}/api/instances`, { headers: await auth(), data: { moduleId: 'file-manager', name: 'Edition', config: { transport: 'local', basePath: dir } } });
    expect(created.status(), await created.text()).toBe(201);
    id = (await created.json()).id;
    const storage = `file-manager:${id}`;

    await page.goto('/');
    await page.getByLabel('Adresse e-mail').fill('admin@example.com');
    await page.getByLabel('Mot de passe').fill('e2e-password-1');
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await openApp(page, 'file-manager');
    await page.locator(`[data-ref="${storage}"]`).click();

    // Double-clic sur un fichier texte : l'éditeur s'ouvre.
    await row(page, 'conf.json').locator('td').nth(2).dblclick();
    const ed = page.getByTestId('fe-workspace');
    await expect(ed).toBeVisible();
    await expect(code(page)).toContainText('"port":80');
    await expect(page.getByTestId('fe-language')).toHaveValue('JSON');
    await expect(code(page).locator('.cm-line span[class]').first()).toBeVisible(); // coloration appliquée

    // Formater puis Ctrl+S : écrit à l'emplacement d'origine.
    await page.getByTestId('fe-format').click();
    await expect(page.getByTestId('fe-tab')).toHaveAttribute('data-dirty', 'true');
    await code(page).click();
    await page.keyboard.press('Control+s');
    await expect.poll(() => disk('conf.json')).toBe('{\n  "port": 80\n}');
    await expect(page.getByTestId('fe-tab')).toHaveAttribute('data-dirty', 'false');

    // Erreur de syntaxe signalée.
    await code(page).click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('oops');
    await expect(page.locator('[data-testid="fe-code"] .cm-lint-marker-error:visible').first()).toBeVisible();

    // Fermer la fenêtre avec des modifications : confirmation, refusée ici.
    const win = page.locator('[data-testid="window-workspace"][data-module="file-editor"]');
    page.once('dialog', (d) => void d.dismiss());
    await win.getByRole('button', { name: 'Fermer', exact: true }).click();
    await expect(ed).toBeVisible();

    // Second fichier, par le bouton « Ouvrir dans l'éditeur » : second onglet, CRLF préservé.
    await win.getByRole('button', { name: 'Réduire', exact: true }).click();
    await row(page, 'compose.yml').locator('input[type="checkbox"]').check();
    await page.getByTestId('fm-edit').click();
    await expect(page.getByTestId('fe-tab')).toHaveCount(2);
    await expect(code(page)).toContainText('nginx');
    await expect(page.getByTestId('fe-status')).toContainText('CRLF');
    await code(page).click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('# fin');
    await page.getByTestId('fe-save').click();
    await expect.poll(() => disk('compose.yml')).toBe('services:\r\n  web:\r\n    image: nginx\r\n# fin');

    // Modifié ailleurs pendant l'édition : conflit, rien n'est écrasé sans accord.
    await writeFile(path.join(dir, 'compose.yml'), 'ailleurs: true\n');
    await code(page).click();
    await page.keyboard.type('!');
    await page.keyboard.press('Control+s');
    await expect(page.getByTestId('fe-conflict-reload')).toBeVisible();
    expect(await disk('compose.yml')).toBe('ailleurs: true\n');
    await page.getByTestId('fe-conflict-reload').click();
    await expect(code(page)).toContainText('ailleurs: true');

    // Nouveau fichier, enregistré sous un nom choisi : le langage suit l'extension.
    await page.getByTestId('fe-new').click();
    await code(page).click();
    await page.keyboard.type('print(1)');
    await page.getByTestId('fe-save').click();
    await page.getByTestId('fe-dialog-storage').selectOption(storage);
    await page.getByTestId('fe-dialog-name').fill('script.py');
    await page.getByTestId('fe-dialog-submit').click();
    await expect.poll(() => disk('script.py')).toBe('print(1)');
    await expect(page.getByTestId('fe-language')).toHaveValue('Python');
    if (process.env.FE_SCREENSHOT) await page.screenshot({ path: process.env.FE_SCREENSHOT });

    // Un binaire continue de se télécharger au double-clic.
    await win.getByRole('button', { name: 'Réduire', exact: true }).click();
    const [download] = await Promise.all([page.waitForEvent('download'), row(page, 'photo.png').locator('td').nth(2).dblclick()]);
    expect(download.suggestedFilename()).toBe('photo.png');

    // MCP : refusé tant que l'IA n'a que la lecture, accepté avec le droit d'écriture.
    const args = { storage, path: 'script.py', find: 'print(1)', replace: 'print(2)' };
    expect((await callTool('file_editor_replace_text', args)).isError).toBe(true);
    expect(await disk('script.py')).toBe('print(1)');
    expect((await request.patch(`${BACKEND}/api/instances/${id}`, { headers: await auth(), data: { config: { aiAccess: 'write' } } })).status()).toBe(200);
    const done = await callTool('file_editor_replace_text', args);
    expect(done.text).toContain('ok');
  } finally {
    if (id) await request.delete(`${BACKEND}/api/instances/${id}`, { headers: await auth() });
    await rm(dir, { recursive: true, force: true });
  }
});
