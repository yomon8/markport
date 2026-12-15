import type { Page } from '@playwright/test';

export async function openAppSettings(page: Page): Promise<void> {
  const settings = page.getByRole('button', { name: 'App settings', exact: true });
  if (await settings.getAttribute('aria-expanded') !== 'true') await settings.click();
}

export async function clickFileAction(page: Page, pane: '#file-title' | '#right-title', name: string): Promise<void> {
  const title = page.locator(pane);
  const direct = title.getByRole('button', { name, exact: true });
  if (await direct.isVisible()) {
    await direct.click();
  } else {
    await title.getByRole('button', { name: 'File actions', exact: true }).click();
    await title.getByRole('menuitem', { name, exact: true }).or(title.getByRole('menuitemradio', { name, exact: true })).click();
  }
}
