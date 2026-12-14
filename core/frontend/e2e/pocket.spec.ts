import { expect, test, type Page } from '@playwright/test';

const EMAIL = 'admin@example.com';
const PASSWORD = 'e2e-password-1';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

async function login(page: Page) {
  await page.goto('/');
  await page.getByLabel(/Adresse e-mail|Email address/).fill(EMAIL);
  await page.getByLabel(/Mot de passe|Password/).fill(PASSWORD);
  await page.getByRole('button', { name: /Se connecter|Sign in/ }).click();
  await expect(page.getByTestId('pocket-shell')).toBeVisible();
}

test.describe('Pocket View (mobile)', () => {
  test('bascule automatique vers Pocket, 4 onglets, aucun débordement horizontal', async ({ page }) => {
    await login(page);
    await expect(page.getByTestId('desktop')).toHaveCount(0);
    await expect(page.getByRole('tab')).toHaveCount(4);
    for (const id of ['urgence', 'modules', 'assistant', 'system']) {
      await page.getByTestId(`pocket-tab-${id}`).click();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
      expect(overflow, `onglet ${id}`).toBe(false);
    }
  });

  test('cibles tactiles ≥ 44 px dans la barre d\'onglets et l\'en-tête', async ({ page }) => {
    await login(page);
    for (const loc of [page.getByRole('tab'), page.getByTestId('pocket-profile')]) {
      for (const b of await loc.all()) {
        const box = (await b.boundingBox())!;
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.width).toBeGreaterThanOrEqual(44);
      }
    }
  });

  test('ouverture d\'un module en plein écran puis retour', async ({ page }) => {
    await login(page);
    await page.getByTestId('pocket-tab-modules').click();
    const first = page.locator('[data-testid^="pocket-module-"]').first();
    await expect(first).toBeVisible();
    await first.click();
    await expect(page.getByTestId('pocket-module-fullscreen')).toBeVisible();
    await page.getByTestId('pocket-back').click();
    await expect(page.getByTestId('pocket-module-fullscreen')).toHaveCount(0);
  });

  test('hors ligne : bandeau discret', async ({ page, context }) => {
    await login(page);
    await context.setOffline(true);
    await expect(page.getByTestId('offline-banner')).toBeVisible();
    await context.setOffline(false);
    await expect(page.getByTestId('offline-banner')).toHaveCount(0);
  });

  test('mode Bureau forcé : le bureau classique revient', async ({ page }) => {
    await login(page);
    await page.getByTestId('pocket-tab-system').click();
    await page.getByRole('radio', { name: /Bureau Desktop|Desktop/ }).click();
    await expect(page.getByTestId('desktop')).toBeVisible();
  });
});
