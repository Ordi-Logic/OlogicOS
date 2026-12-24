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

const shot = (page: Page, name: string) => page.screenshot({ path: `e2e/screens/${name}.png` });
const fullscreen = (page: Page) => page.getByTestId('pocket-module-fullscreen');

test.describe('Pocket : ouverture des fenêtres', () => {
  test('widget → module (instance conservée), onglets, bouton Retour, écrans et paysage', async ({ page }) => {
    // Préparation sur le bureau : une instance et son widget.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.getByLabel(/Adresse e-mail|Email address/).fill(EMAIL);
    await page.getByLabel(/Mot de passe|Password/).fill(PASSWORD);
    await page.getByRole('button', { name: /Se connecter|Sign in/ }).click();
    await expect(page.getByTestId('desktop')).toBeVisible();
    await page.evaluate(async () => {
      const { accessToken } = await (await fetch('/api/auth/refresh', { method: 'POST' })).json();
      const headers = { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' };
      const created = await fetch('/api/instances', { method: 'POST', headers, body: JSON.stringify({ moduleId: 'demo', name: 'poche', config: { endpoint: 'https://example.test', token: 'e2e-token-value' } }) });
      if (!created.ok) throw new Error(await created.text());
      await fetch('/api/auth/me', { method: 'PATCH', headers, body: JSON.stringify({ locale: 'fr' }) });
    });
    await page.reload();
    await page.getByRole('button', { name: 'Organiser le bureau' }).click();
    await page.getByRole('button', { name: 'Ajouter un widget' }).click();
    const add = page.getByRole('dialog').last();
    await add.getByLabel('Instance').selectOption({ label: 'poche' });
    await add.getByRole('button', { name: 'Ajouter au bureau' }).click();
    await page.getByRole('button', { name: 'Terminer' }).click();
    await page.waitForTimeout(1500); // anti-rebond de sauvegarde du bureau

    // Le bouton d'ouverture du widget affiche bien le module sur mobile.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId('pocket-shell')).toBeVisible();
    const openButton = page.getByRole('button', { name: 'Ouvrir l\'espace de travail — poche' });
    await openButton.scrollIntoViewIfNeeded();
    await shot(page, 'pocket-widget');
    await openButton.click();
    await expect(fullscreen(page)).toBeVisible();
    const picker = fullscreen(page).getByRole('combobox');
    await expect(picker.locator('option:checked')).toHaveText('poche');
    await shot(page, 'pocket-module');

    // Changer d'onglet masque le module sans le démonter.
    await picker.selectOption({ index: 0 });
    const chosen = await picker.inputValue();
    await page.getByTestId('pocket-tab-modules').click();
    await expect(fullscreen(page)).toHaveCount(0);
    await page.getByTestId('pocket-module-demo').click();
    await expect(fullscreen(page).getByRole('combobox')).toHaveValue(chosen);

    // Le bouton Retour du téléphone ferme le module sans quitter l'application.
    await page.goBack();
    await expect(fullscreen(page)).toHaveCount(0);
    await expect(page.getByTestId('pocket-module-demo')).toBeVisible();

    // Applications et sections du menu Système, refermées par Retour.
    await page.getByTestId('pocket-tab-system').click();
    await shot(page, 'pocket-system');
    await page.getByTestId('pocket-app-events').click();
    await expect(page.getByTestId('pocket-app-fullscreen')).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId('pocket-app-fullscreen')).toHaveCount(0);
    await page.getByTestId('pocket-system-profile').click();
    await page.getByTestId('pocket-system-section').getByRole('button', { name: 'Notifications' }).click();
    await expect(page.getByTestId('push-blocked')).toBeVisible(); // serveur de développement : pas de service worker
    await shot(page, 'pocket-push');
    await page.goBack();
    await expect(page.getByTestId('pocket-system-profile')).toBeVisible();

    // Cloche et panneau dans l'écran.
    await page.getByTestId('pocket-bell').click();
    const history = page.getByRole('banner').getByRole('button', { name: 'Journal d\'événements' });
    const box = (await history.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    await history.click();
    await expect(page.getByTestId('pocket-app-fullscreen')).toBeVisible();
    await page.getByTestId('pocket-back').click();

    // Un téléphone tourné en paysage reste en vue mobile.
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(page.getByTestId('pocket-shell')).toBeVisible();
    await expect(page.getByTestId('desktop')).toHaveCount(0);
  });
});
