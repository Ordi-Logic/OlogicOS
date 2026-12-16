import { expect, test } from '@playwright/test';
import { openApp } from './helpers';

test('coffre-fort : créer, lier deux instances, tourner, révéler, refuser la suppression', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel(/Adresse e-mail|Email address/).fill('admin@example.com');
  await page.getByLabel(/Mot de passe|Password/).fill('e2e-password-1');
  await page.getByRole('button', { name: /Se connecter|Sign in/ }).click();
  await expect(page.getByTestId('desktop')).toBeVisible();
  // Les préférences du compte admin peuvent avoir été laissées en anglais par une spec précédente.
  await page.getByRole('group', { name: /^(Langue|Language)$/ }).getByRole('button', { name: 'fr' }).click();
  await expect(page.getByRole('group', { name: 'Langue' })).toBeVisible();

  await openApp(page, 'vault');
  const vault = page.getByTestId('vault-window');
  await vault.getByRole('button', { name: 'Nouvel identifiant' }).click();
  let form = page.getByTestId('vault-form');
  await form.getByLabel('Nom *').fill('Jeton partagé');
  await form.getByLabel('Type').selectOption('api_token');
  await form.getByLabel('Jeton *').fill('premier-jeton');
  await form.getByRole('button', { name: 'Enregistrer' }).click();
  const card = vault.getByTestId('vault-card');
  await expect(card).toContainText('Jeton partagé');
  await expect(card).toContainText('Non utilisé');

  await openApp(page, 'instances');
  const win = page.getByTestId('window-instances');
  await win.getByRole('button', { name: /Démo/ }).click();
  for (const name of ['coffre-1', 'coffre-2']) {
    await win.getByRole('button', { name: 'Nouvelle instance' }).click();
    const dlg = page.getByRole('dialog').last();
    await dlg.getByLabel('Nom de l\'instance').fill(name);
    await dlg.getByLabel(/Point d'accès/).fill('https://example.test');
    await dlg.getByLabel('Depuis le Coffre-Fort OlogicOS').check();
    await expect(dlg.locator('input[type=password]')).toHaveCount(0);
    await dlg.getByLabel(/Identifiant du coffre pour/).selectOption({ label: 'Jeton partagé' });
    if (name === 'coffre-1') await page.screenshot({ path: 'e2e/screens/vault-picker.png' });
    await dlg.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(win.getByRole('cell', { name, exact: true })).toBeVisible();
  }
  await win.getByRole('button', { name: 'Fermer' }).click();

  // Le compteur vient du serveur : rouvrir la fenêtre le recharge.
  await page.getByTestId('window-vault').getByRole('button', { name: 'Fermer' }).click();
  await openApp(page, 'vault');
  await expect(card).toContainText('Utilisé par 2 instances');
  await page.screenshot({ path: 'e2e/screens/vault-window.png' });

  await card.getByRole('button', { name: 'Rotation / Modifier' }).click();
  form = page.getByTestId('vault-form');
  await form.getByLabel('Remplacer le secret (rotation)').check();
  await expect(form).toContainText('appliquée immédiatement à 2 instances');
  await form.getByLabel('Jeton *').fill('second-jeton');
  await form.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(form).toHaveCount(0);

  await card.getByRole('button', { name: 'Révéler / Copier' }).click();
  const reveal = page.getByTestId('vault-reveal');
  await expect(reveal).not.toContainText('second-jeton');
  await reveal.getByRole('button', { name: 'Révéler' }).click();
  await expect(reveal).toContainText('second-jeton');
  await reveal.getByRole('button', { name: 'Fermer' }).click();

  await card.getByRole('button', { name: 'Supprimer Jeton partagé' }).click();
  await expect(page.getByRole('dialog').last()).toContainText('Encore utilisé par 2 instances');
  await expect(page.getByRole('dialog').last().getByRole('button', { name: 'Supprimer', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');

  await vault.getByRole('tab', { name: "Journal d'audit" }).click();
  await expect(vault.locator('table')).toContainText('Révélation');
  await page.screenshot({ path: 'e2e/screens/vault-audit.png' });
});
