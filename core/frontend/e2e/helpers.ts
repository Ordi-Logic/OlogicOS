import { expect, type Page } from '@playwright/test';

/** Ouvre une application (module ou cœur) via le menu « Applications » du dock. */
export async function openApp(page: Page, id: string) {
  if (id === 'instances') { await page.getByTestId('dock-modules').click(); return; }
  await page.getByTestId('dock-launcher').click();
  await page.getByTestId(`launcher-card-${id}`).click();
  await expect(page.getByTestId('app-launcher')).toHaveCount(0);
}

/** Vérifie la présence (ou l'absence) d'une carte dans le lanceur, puis le referme. */
export async function launcherHas(page: Page, id: string, present = true) {
  await page.getByTestId('dock-launcher').click();
  await expect(page.getByTestId(`launcher-card-${id}`)).toHaveCount(present ? 1 : 0);
  await page.keyboard.press('Escape');
}
