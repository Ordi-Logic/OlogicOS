import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'e2e-password-1';

async function login(page: Page, email = 'viewer@example.com') {
  await page.goto('/');
  await page.getByLabel(/Adresse e-mail|Email address/).fill(email);
  await page.getByLabel(/Mot de passe|Password/).fill(PASSWORD);
  await page.getByRole('button', { name: /Se connecter|Sign in/ }).click();
  await expect(page.getByTestId('desktop')).toBeVisible();
}

// Compte dédié (viewer) : les bureaux sont propres à chaque utilisateur, indépendants des autres specs.
test.describe.serial('Bureaux virtuels et mode Kiosque', () => {
  test('bureau initial migré, création, raccourcis, persistance', async ({ page }) => {
    await login(page);
    await expect(page.getByTestId('desktop-tab-0')).toHaveAttribute('aria-selected', 'true');
    await page.getByTestId('desktop-add').click();
    await expect(page.getByTestId('desktop-tab-1')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+Alt+1');
    await expect(page.getByTestId('desktop-tab-0')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Control+Alt+ArrowRight');
    await expect(page.getByTestId('desktop-tab-1')).toHaveAttribute('aria-selected', 'true');
    // Renommage + nuance, puis rechargement.
    await page.getByTestId('desktop-tab-1').click();
    await page.getByTestId('desktop-name').fill('Réseau & Wi-Fi');
    await page.getByTestId('desktop-name').press('Enter');
    await page.getByTestId('accent-amber').click();
    await expect(page.getByTestId('desktop')).toHaveAttribute('data-accent', 'amber');
    await page.waitForTimeout(1500); // anti-rebond de sauvegarde (800 ms)
    await page.reload();
    await expect(page.getByTestId('desktop-tab-1')).toHaveAccessibleName(/Réseau & Wi-Fi/);
  });

  test('fenêtre épinglée visible sur tous les bureaux, fenêtre normale seulement sur le sien', async ({ page }) => {
    await login(page);
    await page.getByTestId('dock-modules').click();
    const win = page.getByRole('dialog').last();
    await expect(win).toBeVisible();
    await page.getByTestId('win-sticky').click();
    await page.keyboard.press('Control+Alt+2');
    await expect(win).toBeVisible();
    await page.getByTestId('win-sticky').click(); // désépinglée : reste sur le bureau 2
    await page.keyboard.press('Control+Alt+1');
    await expect(win).toBeHidden();
  });

  test('mode Kiosque par URL : rotation, bandeau, sortie par Échap', async ({ page }) => {
    await page.goto('/?kiosk=true&cycle=true&interval=5');
    await page.getByLabel(/Adresse e-mail|Email address/).fill('viewer@example.com');
    await page.getByLabel(/Mot de passe|Password/).fill(PASSWORD);
    await page.getByRole('button', { name: /Se connecter|Sign in/ }).click();
    await expect(page.getByTestId('kiosk-ticker')).toBeVisible();
    expect(page.url()).not.toContain('kiosk');
    const name = page.getByTestId('kiosk-desktop-name');
    const first = await name.textContent();
    await expect.poll(async () => name.textContent(), { timeout: 12_000 }).not.toBe(first);
    // Quitter demande le mot de passe ; le rechargement ne contourne pas le verrou.
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('lock-screen')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('lock-screen')).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId('kiosk-ticker')).toBeVisible();
    await page.getByTestId('kiosk-exit').click();
    await page.getByTestId('lock-password').fill('mauvais-mot-de-passe');
    await page.getByTestId('lock-submit').click();
    await expect(page.getByRole('alert')).toBeVisible();
    await page.getByTestId('lock-password').fill(PASSWORD);
    await page.getByTestId('lock-submit').click();
    await expect(page.getByTestId('kiosk-ticker')).toHaveCount(0);
    await expect(page.getByTestId('desktop')).toBeVisible();
  });

  test('mode Kiosque par le bouton : verrouillé comme par URL', async ({ page }) => {
    await login(page);
    await page.getByTestId('kiosk-enter').click();
    await expect(page.getByTestId('kiosk-ticker')).toBeVisible();
    await expect(page.getByTestId('dock-modules')).toHaveCount(0);
    await page.getByTestId('kiosk-exit').click();
    await page.getByTestId('lock-password').fill(PASSWORD);
    await page.getByTestId('lock-submit').click();
    await expect(page.getByTestId('kiosk-ticker')).toHaveCount(0);
  });

  test('verrouillage de la session : fenêtres conservées, rechargement compris', async ({ page }) => {
    await login(page);
    await page.getByTestId('dock-modules').click();
    const win = page.locator('[role="dialog"]:not([data-testid="lock-screen"])').last();
    await expect(win).toBeVisible();
    await page.keyboard.press('Control+Alt+L');
    await expect(page.getByTestId('lock-screen')).toBeVisible();
    await expect(win).toBeHidden();
    await page.getByTestId('lock-password').fill(PASSWORD);
    await page.getByTestId('lock-submit').click();
    await expect(page.getByTestId('lock-screen')).toHaveCount(0);
    await expect(win).toBeVisible();
    const locked = page.waitForResponse((r) => r.url().endsWith('/api/auth/lock'));
    await page.keyboard.press('Control+Alt+L');
    await locked;
    await page.reload();
    await expect(page.getByTestId('lock-screen')).toBeVisible();
    await expect(page.getByTestId('desktop')).toHaveCount(0);
    await page.getByTestId('lock-password').fill(PASSWORD);
    await page.getByTestId('lock-submit').click();
    await expect(page.getByTestId('desktop')).toBeVisible();
  });
});
