import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'e2e-password-1';

async function login(page: Page, email: string) {
  await page.goto('/');
  await page.getByLabel(/Adresse e-mail|Email address/).fill(email);
  await page.getByLabel(/Mot de passe|Password/).fill(PASSWORD);
  await page.getByRole('button', { name: /Se connecter|Sign in/ }).click();
  await expect(page.getByTestId('desktop')).toBeVisible();
}

test('Performance & Scalabilité : télémétrie du moteur, limites par protocole, simulateur de charge', async ({ page }) => {
  await login(page, 'admin@example.com');
  await page.getByRole('button', { name: 'admin@example.com' }).click();
  await page.getByRole('button', { name: /Paramètres système/ }).click();
  await page.getByRole('button', { name: 'Performance & Scalabilité' }).click();

  // Télémétrie Node.js + scheduler.
  await expect(page.getByText('Event Loop Lag (p99)')).toBeVisible();
  await expect(page.getByText('Heap utilisé / total')).toBeVisible();
  await expect(page.getByText('Workers actifs')).toBeVisible();
  await expect(page.getByText('Cycles ignorés').first()).toBeVisible();

  // Limites par protocole éditables (défauts 4 / 6 / 8 / 6).
  await expect(page.getByRole('spinbutton', { name: 'SSH / Telnet' })).toHaveValue('4');
  await expect(page.getByRole('spinbutton', { name: 'Bases de données' })).toHaveValue('6');

  // Simulateur : démarrage, état en cours, arrêt, verdict.
  await page.getByRole('button', { name: 'Lancer le test' }).click();
  await expect(page.getByRole('button', { name: 'Arrêter' })).toBeVisible();
  await expect(page.getByText(/collectes · lag p99/)).toBeVisible();
  await page.waitForTimeout(2500);
  await page.getByRole('button', { name: 'Arrêter' }).click();
  await expect(page.getByRole('button', { name: 'Lancer le test' })).toBeVisible();
  await expect(page.getByText(/Aucune saturation|Charge supportée mais dégradée|Test interrompu/)).toBeVisible();
  await page.screenshot({ path: 'e2e/screens/30-performance.png' });
});
