import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

test('change feed: a workspace edit appears in chat, its diff opens, and Restore undoes it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto('/api/dev/as/john@example.com');
  await expect(page.getByText('Tables', { exact: true })).toBeVisible({ timeout: 45_000 });
  await expect(page.getByTitle('live updates: open')).toBeVisible();
  const name = `feed ${Date.now()}`;
  await page.getByRole('button', { name: 'New table' }).click();
  await page.getByPlaceholder('Table name').fill(name);
  await page.getByRole('button', { name: 'Create with empty repo' }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
  const { tables } = (await (await page.request.get('/api/tables')).json()) as {
    tables: { name: string; repoPath: string }[];
  };
  const repo = tables.find((r) => r.name === name)!.repoPath;

  // Like an AI writing over SSH: a snapshot ~1.5 s later posts a change-feed message.
  writeFileSync(join(repo, 'config.py'), 'DEBUG = True\n');
  await expect(page.getByText('1 file changed (+1 −0): config.py')).toBeVisible();
  await expect(page.getByText('Workspace changed', { exact: true })).toBeVisible();

  // Edit it, then restore it to before that edit.
  await page.waitForTimeout(11_000); // outside the 10 s merge window: a separate feed message
  writeFileSync(join(repo, 'config.py'), 'DEBUG = False\nSECRET_KEY = "oops"\n');
  await expect(page.getByText('1 file changed (+2 −1): config.py')).toBeVisible();
  await page.getByRole('button', { name: 'View changes' }).last().click();
  const dialog = page.getByRole('dialog', { name: 'Workspace changes' });
  await expect(dialog.locator('.monaco-diff-editor')).toContainText('SECRET_KEY');
  page.once('dialog', (d) => void d.accept());
  await dialog.getByRole('button', { name: 'Restore this file to before this change' }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => readFileSync(join(repo, 'config.py'), 'utf8')).toBe('DEBUG = True\n');
  // The restore is itself a change in the feed.
  await expect(page.getByText(/config\.py/).last()).toBeVisible();

  // Restoring the first change (which created the file) deletes it, after a clear warning.
  await page.getByRole('button', { name: 'View changes' }).first().click();
  page.once('dialog', (d) => {
    expect(d.message()).toContain("didn't exist before this change");
    void d.accept();
  });
  await page
    .getByRole('dialog', { name: 'Workspace changes' })
    .getByRole('button', { name: /Restore this file/ })
    .click();
  await expect.poll(() => existsSync(join(repo, 'config.py'))).toBe(false);
});
