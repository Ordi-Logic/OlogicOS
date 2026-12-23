import { expect, test } from '@playwright/test';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openApp } from './helpers';

test('build servi par le backend : CSP stricte respectée, temps réel, routes SPA, rechargement', async ({ page, request }) => {
  const violations: string[] = [];
  const problems: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(e.message));
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => { (window as unknown as { __csp: string[] }).__csp ??= []; (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`); });
  });

  // Le serveur e2e ne monte pas l'assistant de premier démarrage : sans cela, son sondage de statut répondrait 404.
  await page.route('**/api/system/setup/status', (r) => r.fulfill({ json: { isInitialized: true } }));
  const res = await page.goto('/');
  const csp = res!.headers()['content-security-policy'] ?? '';
  expect(csp).toContain("script-src 'self'");
  expect(csp).not.toContain('upgrade-insecure-requests'); // HTTP simple : sinon le navigateur casserait les ressources
  expect(res!.headers()['x-content-type-options']).toBe('nosniff');

  await page.getByLabel('Adresse e-mail').fill('admin@example.com');
  await page.getByLabel('Mot de passe').fill('e2e-password-1');
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByTestId('desktop')).toBeVisible();
  await expect(page.getByRole('img', { name: 'Temps réel actif' })).toBeVisible(); // WebSocket autorisé par connect-src 'self'

  // Applications chargées à la demande (chunks) + UI de module compilée.
  await openApp(page, 'instances');
  // ping-monitor vient du sous-module modules-homelab, absent d'un clone simple.
  if (existsSync(fileURLToPath(new URL('../../../modules-homelab/ping-monitor/module.json', import.meta.url)))) {
    await expect(page.getByTestId('window-instances').getByRole('button', { name: /Surveillance réseau/ })).toBeVisible();
  }
  await openApp(page, 'system-health');
  await expect(page.getByTestId('window-workspace')).toBeVisible();

  // Éditeur de code : styles injectés et coloration chargée à la demande, sous la même CSP.
  await openApp(page, 'file-editor');
  await page.getByTestId('fe-new').click();
  await page.getByTestId('fe-language').selectOption('JSON');
  await page.locator('[data-testid="fe-code"] .cm-content').click();
  await page.keyboard.type('true');
  await expect(page.locator('[data-testid="fe-code"] .cm-line span[class]').first()).toBeVisible();
  page.on('dialog', (d) => void d.accept()); // onglet non enregistré : le rechargement ci-dessous demande confirmation

  // Thème : le script externe applique le thème dès le chargement (pas de flash, pas de script inline).
  await page.getByRole('button', { name: 'Thème' }).click();
  await page.getByRole('radio', { name: 'OlogicOS clair' }).click();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'ologicos-light');
  await expect(page.getByTestId('desktop')).toBeVisible();

  // Une route inconnue côté client retombe sur l'application ; l'API garde ses 404 JSON.
  const deep = await request.get('/une/route/cliente', { headers: { accept: 'text/html' } });
  expect(deep.status()).toBe(200);
  expect(await deep.text()).toContain('<div id="root">');
  const api = await request.get('/api/inconnu', { headers: { accept: 'text/html' } });
  expect(api.status()).toBe(401); // pas de JWT : l'API ne sert jamais d'HTML

  expect(await page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? [])).toEqual(violations);
  // Seule erreur tolérée : le 401 du sondage de session (/api/auth/refresh sans cookie) au tout premier chargement.
  expect(problems.filter((p) => !/favicon|status of 401/i.test(p))).toEqual([]);
});
