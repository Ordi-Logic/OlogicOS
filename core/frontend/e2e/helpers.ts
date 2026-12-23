import { expect, type Page } from '@playwright/test';

/** Ouvre le lanceur avec « tout afficher » : par défaut il masque les modules sans instance. */
async function openLauncher(page: Page) {
  await page.getByTestId('dock-launcher').click();
  const showAll = page.getByTestId('launcher-show-all');
  if ((await showAll.getAttribute('aria-pressed')) !== 'true') await showAll.click();
}

/** Sélectionne un module dans « Modules & instances » (catégories repliées : la recherche les déplie). */
export async function selectModule(page: Page, name: string) {
  const win = page.getByTestId('window-instances');
  await win.getByLabel(/Rechercher un module/).fill(name);
  await win.getByRole('button', { name: new RegExp(name) }).click();
}

/** Ouvre une application (module ou cœur) via le menu « Applications » du dock. */
export async function openApp(page: Page, id: string) {
  if (id === 'instances') { await page.getByTestId('dock-modules').click(); return; }
  await openLauncher(page);
  await page.getByTestId(`launcher-card-${id}`).click();
  await expect(page.getByTestId('app-launcher')).toHaveCount(0);
}

/** Vérifie la présence (ou l'absence) d'une carte dans le lanceur, puis le referme. */
export async function launcherHas(page: Page, id: string, present = true) {
  await openLauncher(page);
  await expect(page.getByTestId(`launcher-card-${id}`)).toHaveCount(present ? 1 : 0);
  await page.keyboard.press('Escape');
}
