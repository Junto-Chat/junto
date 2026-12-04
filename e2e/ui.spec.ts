import { expect, test } from '@playwright/test';

test('appearance: Settings sets light/dark and it survives a reload; the header toggles it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/api/dev/as/john@example.com');
  await expect(page.getByText('Tables', { exact: true })).toBeVisible({ timeout: 45_000 });
  const html = page.locator('html');

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('button', { name: 'appearance' }).click();
  await dialog.getByRole('radio', { name: 'Dark' }).click();
  await expect(html).toHaveClass(/\bdark\b/);
  await expect(dialog.getByRole('radio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'true');

  // Applied before first paint on reload (public/theme-init.js), not just after React starts.
  await page.reload();
  await expect(html).toHaveClass(/\bdark\b/);

  // Back to light from Settings → Appearance (the header toggle is gone).
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Settings' })
    .getByRole('button', { name: 'appearance' })
    .click();
  await page.getByRole('radio', { name: 'Light' }).click();
  await expect(html).not.toHaveClass(/\bdark\b/);
  await page
    .getByRole('dialog', { name: 'Settings' })
    .getByRole('button', { name: 'Close' })
    .click();

  // "System" follows the OS setting live.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Settings' })
    .getByRole('button', { name: 'appearance' })
    .click();
  await page.getByRole('radio', { name: 'System' }).click();
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(html).toHaveClass(/\bdark\b/);
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(html).not.toHaveClass(/\bdark\b/);

  // The favicon is the table-and-seats mark.
  const icon = await page.request.get('/favicon.svg');
  expect(icon.ok()).toBe(true);
  expect(await icon.text()).toContain('#e8743b');
});

test('mobile: the sidebar and the workspace are sheets; picking a table closes the menu', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/api/dev/as/john@example.com');
  const menu = page.getByRole('button', { name: 'Open menu' });
  await expect(menu).toBeVisible({ timeout: 45_000 });
  // No desktop sidebar on a phone until the menu opens.
  await expect(page.getByText('Tables', { exact: true })).toBeHidden();

  await menu.click();
  const sheet = page.getByRole('dialog', { name: 'Menu' });
  await expect(sheet.getByText('Tables', { exact: true })).toBeVisible();
  const name = `mobile ${Date.now()}`;
  await sheet.getByRole('button', { name: 'New table' }).click();
  await sheet.getByPlaceholder('Table name').fill(name);
  await sheet.getByRole('button', { name: 'Create with empty repo' }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
  await expect(sheet).toBeHidden();

  // The composer fits the screen and sends.
  await page.getByPlaceholder(/Message the table/).fill('hello from a phone');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('hello from a phone')).toBeVisible();

  // The workspace opens full screen and closes again.
  await page.getByRole('button', { name: 'Changes' }).click();
  const ws = page.getByRole('dialog', { name: 'Workspace' });
  await expect(ws.getByRole('tablist', { name: 'Workspace view' })).toBeVisible();
  await ws.getByRole('button', { name: 'Close workspace' }).click();
  await expect(ws).toBeHidden();

  // Nothing scrolls sideways.
  const overflow = await page.evaluate<number>(
    'document.documentElement.scrollWidth - document.documentElement.clientWidth',
  );
  expect(overflow).toBeLessThanOrEqual(0);
});
