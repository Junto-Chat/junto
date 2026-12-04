import { expect, test } from '@playwright/test';

test('setup checklist and invite (host)', async ({ page }) => {
  await page.goto('/api/dev/as/john@example.com');
  await expect(page.getByText('Tables', { exact: true })).toBeVisible({ timeout: 45_000 });
  // Not set up yet: the strip shows itself; the checklist explains each fix.
  await page.getByRole('button', { name: /Setup: \d\/5 done/ }).click();
  const panel = page.getByRole('dialog', { name: 'Setup checklist' });
  await expect(panel).toContainText('john@example.com');
  await expect(panel).toContainText('/install.sh | sh');
  await expect(panel).toContainText('Room server (host)');
  await panel.getByRole('button', { name: 'Close' }).click();

  await page.getByRole('button', { name: 'Invite', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Invite a teammate' });
  await expect(dialog).toContainText('<ask me for the invite link>');
  await dialog
    .getByPlaceholder('https://login.tailscale.com/…')
    .fill('https://login.tailscale.com/admin/invite/test123');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.locator('pre')).toContainText(
    'https://login.tailscale.com/admin/invite/test123',
  );
  await expect(dialog.locator('pre')).toContainText('/install.sh | sh');
});
