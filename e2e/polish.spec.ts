import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

test('ports list, settings (AI name), and the shortcuts help', async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto('/api/dev/as/john@example.com');
  await expect(page.getByText('Tables', { exact: true })).toBeVisible({ timeout: 45_000 });
  await expect(page.getByTitle('live updates: open')).toBeVisible();
  const name = `ports ${Date.now()}`;
  await page.getByRole('button', { name: 'New table' }).click();
  await page.getByPlaceholder('Table name').fill(name);
  await page.getByRole('button', { name: 'Create with empty repo' }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
  const { tables } = (await (await page.request.get('/api/tables')).json()) as {
    tables: { name: string; repoPath: string; slug: string }[];
  };
  const table = tables.find((r) => r.name === name)!;

  // The workspace reporter's file appears → the ports list updates live.
  const runtime = join(table.repoPath, '..', '.junto-runtime');
  mkdirSync(runtime, { recursive: true });
  writeFileSync(
    join(runtime, 'ports.json'),
    JSON.stringify({
      ts: Date.now(),
      ports: [
        {
          port: 8000,
          address: '0.0.0.0',
          process: 'python3',
          pid: 1,
          cwd: `/workspace/${table.slug}`,
        },
      ],
    }),
  );
  await page.getByRole('tab', { name: 'services' }).click();
  const link = page.getByRole('link', { name: 'Open python3' });
  await expect(link).toBeVisible({ timeout: 15_000 });
  await expect(link).toHaveAttribute('href', /:8000$/);

  // Settings: rename the AI; the people list follows.
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByLabel('AI name').fill('Johnbot');
  await dialog.getByRole('button', { name: 'Save AI', exact: true }).click();
  await expect(dialog.getByText('Saved.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('[data-testid^="ai-status-"]', { hasText: 'Johnbot' })).toBeVisible();
  // put it back for other tests
  await page.request.patch('/api/me', {
    data: { aiName: "John's Claude" },
    headers: { origin: 'http://127.0.0.1:5173' },
  });

  await page.locator('body').click();
  await page.keyboard.press('?');
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toContainText('/new');
});

test('table auto-compress threshold saves at phone width', async ({ page }) => {
  await page.goto('/api/dev/as/john@example.com');
  const name = `compression ${Date.now()}`;
  await page.getByRole('button', { name: 'New table' }).click();
  await page.getByPlaceholder('Table name').fill(name);
  await page.getByPlaceholder('Table name').press('Enter');
  await expect(page.getByRole('heading', { name })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 740 });
  await page.getByRole('button', { name: 'Table settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  const threshold = dialog.getByRole('spinbutton', { name: 'Auto-compress threshold (tokens)' });
  await expect(threshold).toHaveValue('50000');
  await threshold.fill('95000');
  await threshold.press('Enter');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Table settings', exact: true }).click();
  await expect(threshold).toHaveValue('95000');
  const bounds = (await threshold.boundingBox())!;
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(375);
});

test('profile shows the default AI directly below the name and saves its model and effort', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 740 });
  await page.goto('/api/dev/as/john@example.com');
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  const primary = dialog.getByRole('group', { name: 'Default AI' });
  const before = await page.request.get('/api/me/agents');
  const {
    agents: [original],
  } = (await before.json()) as {
    agents: { id: string; provider: string; model: string | null; effort: string | null }[];
  };
  try {
    const profileName = dialog.getByLabel('Display name');
    const aiHeading = dialog.getByRole('heading', { name: 'Your AIs', exact: true });
    expect((await aiHeading.boundingBox())!.y).toBeGreaterThan(
      (await profileName.boundingBox())!.y,
    );
    await expect(primary.getByRole('button', { name: 'Remove' })).toHaveCount(0);
    await primary.getByLabel('Coding agent').selectOption('codex');
    await expect(primary.getByLabel('Effort')).toBeDisabled();
    await primary.getByLabel('Model', { exact: true }).selectOption('gpt-6.2-sol');
    await primary.getByLabel('Effort').selectOption('high');
    await primary.getByRole('button', { name: 'Save AI' }).click();
    await expect(primary.getByRole('status')).toHaveText('Saved.');
    await page.reload();
    await page.getByRole('button', { name: 'Open menu' }).click();
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    await expect(primary.getByLabel('Model', { exact: true })).toHaveValue('gpt-6.2-sol');
    await expect(primary.getByLabel('Effort')).toHaveValue('high');
    const box = await primary.getByLabel('Effort').boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(375);
  } finally {
    if (original) {
      await page.request.patch(`/api/me/agents/${original.id}`, {
        data: { provider: original.provider, model: original.model, effort: original.effort },
      });
    }
  }
});
