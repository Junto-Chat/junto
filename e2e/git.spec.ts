import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

test('git panel: stage, diff, commit as the human, and live refresh after an outside commit', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto('/api/dev/as/john@example.com');
  await expect(page.getByText('Tables', { exact: true })).toBeVisible({ timeout: 45_000 });
  const name = `git ${Date.now()}`;
  await page.getByRole('button', { name: 'New table' }).click();
  await page.getByPlaceholder('Table name').fill(name);
  await page.getByRole('button', { name: 'Create with empty repo' }).click();
  const { tables } = (await (await page.request.get('/api/tables')).json()) as {
    tables: { name: string; repoPath: string }[];
  };
  const repo = tables.find((r) => r.name === name)!.repoPath;

  writeFileSync(join(repo, 'app.py'), 'print("hi")\n');
  await page.getByRole('tab', { name: 'git' }).click();
  await expect(page.getByText('Untracked')).toBeVisible();

  // Diff of an untracked file, then stage it and commit.
  await page.getByRole('button', { name: 'app.py' }).first().click();
  await expect(page.locator('.monaco-diff-editor')).toContainText('print("hi")');
  await page.getByRole('button', { name: 'app.py' }).first().hover();
  await page.getByTitle('Stage').click();
  await expect(page.getByText('Staged')).toBeVisible();
  await page.getByPlaceholder(/Commit message/).fill('Add app');
  await page.getByRole('button', { name: 'Commit 1 file' }).click();
  await expect(page.getByText('No changes.')).toBeVisible();
  await expect(page.getByRole('button', { name: /Add app/ })).toContainText('John');
  expect(
    execFileSync('git', ['-C', repo, 'log', '-1', '--format=%an <%ae>'], { encoding: 'utf8' }),
  ).toBe('John <john@example.com>\n');

  // Someone commits outside the app (like an AI over SSH): the panel refreshes by itself.
  writeFileSync(join(repo, 'b.txt'), 'b');
  execFileSync('git', ['-C', repo, 'add', 'b.txt']);
  execFileSync('git', [
    '-C',
    repo,
    '-c',
    "user.name=John's Claude",
    '-c',
    'user.email=john@example.com',
    'commit',
    '-qm',
    'AI commit',
  ]);
  await expect(page.getByRole('button', { name: /AI commit/ })).toBeVisible();

  // Network buttons are disabled until GitHub is connected; the dialog offers device flow (the built-in
  // OAuth App). Not clicked through: that would call github.com. The 503 "isn't set up" path is in github.test.ts.
  await expect(page.getByRole('button', { name: 'push', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Connect GitHub' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Connect GitHub' });
  await expect(dialog).toContainText('approve a code on github.com');
  await expect(dialog.getByRole('button', { name: 'Connect GitHub' })).toBeEnabled();
});
