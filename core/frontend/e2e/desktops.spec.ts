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
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('kiosk-ticker')).toHaveCount(0);
  });
});
