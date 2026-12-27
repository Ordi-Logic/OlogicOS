import { expect, test, type Page } from '@playwright/test';
import { openApp, launcherHas, selectModule } from './helpers';

const EMAIL = 'admin@example.com';
const PASSWORD = 'e2e-password-1';
const shot = (page: Page, name: string) => page.screenshot({ path: `e2e/screens/${name}.png` });

async function login(page: Page) {
  await page.goto('/');
  await page.getByLabel(/Adresse e-mail|Email address/).fill(EMAIL);
  await page.getByLabel(/Mot de passe|Password/).fill(PASSWORD);
  await page.getByRole('button', { name: /Se connecter|Sign in/ }).click();
  await expect(page.getByTestId('desktop')).toBeVisible();
}

async function createInstance(page: Page, name: string) {
  await page.getByRole('button', { name: 'Nouvelle instance' }).click();
  const dlg = page.getByRole('dialog').last();
  await dlg.getByLabel('Nom de l\'instance').fill(name);
  await dlg.getByLabel(/Point d'accès/).fill('https://example.test');
  await dlg.getByLabel(/Jeton/).fill('super-secret-token');
  await dlg.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
}

test.describe.serial('OlogicOS', () => {
  test('connexion : refus puis succès', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByLabel('Adresse e-mail')).toBeVisible();
    await shot(page, '01-login');
    await page.getByLabel('Adresse e-mail').fill(EMAIL);
    await page.getByLabel('Mot de passe').fill('mauvais-mot-de-passe');
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await expect(page.getByRole('alert')).toContainText('Identifiants invalides');
    await page.getByLabel('Mot de passe').fill(PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await expect(page.getByTestId('desktop')).toBeVisible();
    await expect(page.getByRole('img', { name: 'Temps réel actif' })).toBeVisible();
  });

  test('instances, widget temps réel, alerte, langue, thème, persistance', async ({ page }) => {
    await login(page);

    // Le module de test apparaît dans le dock ; _template n'y est pas.
    await launcherHas(page, 'demo');
    await launcherHas(page, '_template', false);

    // Créer deux instances via la fenêtre « Modules & instances ».
    await openApp(page, 'instances');
    const win = page.getByTestId('window-instances');
    await expect(win).toBeVisible();
    await selectModule(page, 'Démo');
    await createInstance(page, 'alpha');
    await shot(page, '02-instances');

    // Le secret n'est jamais renvoyé au navigateur.
    const list = await page.evaluate(async () => {
      const r = await fetch('/api/auth/refresh', { method: 'POST' });
      const { accessToken } = await r.json();
      const res = await fetch('/api/instances?moduleId=demo', { headers: { authorization: `Bearer ${accessToken}` } });
      return res.text();
    });
    expect(list).not.toContain('super-secret-token');
    expect(list).toContain('********');

    // Une instance qui échoue produit une alerte : toast + pastille sur la cloche.
    await createInstance(page, 'broken');
    await expect(page.getByRole('alert').filter({ hasText: /broken|panne|job/i }).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('unread')).toBeVisible();
    await shot(page, '03-alerte');

    // Épingler un widget pour « alpha » et le voir se mettre à jour en temps réel.
    await win.getByRole('button', { name: 'Fermer' }).click();
    await page.getByRole('button', { name: 'Organiser le bureau' }).click();
    await page.getByRole('button', { name: 'Ajouter un widget' }).click();
    const add = page.getByRole('dialog').last();
    await add.getByLabel('Instance').selectOption({ label: 'alpha' });
    await add.getByRole('button', { name: 'Ajouter au bureau' }).click();
    await page.getByRole('button', { name: 'Terminer' }).click();
    const ticks = page.getByTestId('demo-ticks');
    await expect(ticks).toBeVisible();
    await expect.poll(async () => Number(await ticks.textContent()), { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
    await shot(page, '04-widget');

    // Langue + thème sans rechargement.
    await page.getByRole('group', { name: 'Langue' }).getByRole('button', { name: 'en' }).click();
    await expect(page.getByRole('button', { name: 'Arrange desktop' })).toBeVisible();
    await page.getByRole('button', { name: 'Theme' }).click();
    await page.getByRole('radio', { name: 'OlogicOS light' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'ologicos-light');
    await shot(page, '05-clair-en');

    // Persistance : après rechargement la session, la langue, le thème et le widget sont restaurés.
    await page.waitForTimeout(1500); // anti-rebond de sauvegarde de la disposition (800 ms)
    await page.reload();
    await expect(page.getByTestId('desktop')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'ologicos-light');
    await expect(page.getByRole('button', { name: 'Arrange desktop' })).toBeVisible();
    await expect(page.getByTestId('demo-widget')).toBeVisible();
  });

  test('déconnexion : retour à l\'écran de connexion, jeton purgé', async ({ page }) => {
    await login(page);
    await page.getByRole('button', { name: EMAIL }).click();
    await page.getByRole('button', { name: /Se déconnecter|Sign out/ }).click();
    await expect(page.getByLabel(/Adresse e-mail|Email address/)).toBeVisible();
    await page.reload();
    await expect(page.getByLabel(/Adresse e-mail|Email address/)).toBeVisible(); // le cookie de refresh a été révoqué
  });
});

test('la recherche globale (Ctrl+K) ouvre une application au clavier', async ({ page }) => {
  await login(page);
  await page.keyboard.press('Control+k');
  const input = page.getByTestId('command-palette-input');
  await expect(input).toBeFocused();
  await input.fill('events');
  await input.press('Enter');
  await expect(page.getByTestId('command-palette')).toHaveCount(0);
  await expect(page.getByTestId('window-events')).toBeVisible();
});
