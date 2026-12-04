import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';

async function as(browser: Browser, login: string): Promise<Page> {
  const page = await (
    await browser.newContext({ viewport: { width: 1500, height: 900 } })
  ).newPage();
  await page.goto(`/api/dev/as/${login}`);
  // The first load of a cold dev server pre-bundles dependencies.
  await expect(page.getByText('Tables', { exact: true })).toBeVisible({ timeout: 45_000 });
  // Live updates connected, so no WebSocket event is missed.
  await expect(page.getByTitle('live updates: open')).toBeVisible();
  return page;
}

async function createTable(page: Page, name: string) {
  await page.getByRole('button', { name: 'New table' }).click();
  await page.getByPlaceholder('Table name').fill(name);
  await page.getByRole('button', { name: 'Create with empty repo' }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
  const res = await page.request.get('/api/tables');
  const { tables } = (await res.json()) as { tables: { name: string; repoPath: string }[] };
  return tables.find((r) => r.name === name)!.repoPath;
}

test('edit, save and see live changes across two browsers', async ({ browser }) => {
  const name = `ws ${Date.now()}`;
  const john = await as(browser, 'john@example.com');
  const repo = await createTable(john, name);
  await expect(john.getByText('Empty repo. Right-click to create a file.')).toBeVisible();

  // John creates hello.txt from the tree's context menu, types, and saves with Ctrl-S.
  john.once('dialog', (d) => void d.accept('hello.txt'));
  await john.getByRole('tree', { name: 'Files' }).click({ button: 'right' });
  await john.getByRole('menuitem', { name: 'New file' }).click();
  await expect(john.getByRole('tab', { name: 'hello.txt' })).toBeVisible();
  await john.locator('.monaco-editor').first().click();
  await expect(john.locator('.monaco-editor.focused')).toBeVisible(); // slow CI: wait for focus before typing
  await john.keyboard.type('Hello from John');
  await expect(john.getByRole('tab', { name: 'hello.txt' })).toHaveAttribute('data-dirty', 'true');
  await john.keyboard.press('Control+S');
  await expect(john.getByRole('tab', { name: 'hello.txt' })).toHaveAttribute('data-dirty', 'false');
  await expect.poll(() => readFileSync(join(repo, 'hello.txt'), 'utf8')).toBe('Hello from John');

  // Stef opens the table and sees the file and its content.
  const stef = await as(browser, 'stef@example.com');
  await stef.getByRole('button', { name }).click();
  await stef.getByRole('treeitem', { name: 'hello.txt' }).click();
  await expect(stef.locator('.view-lines')).toContainText('Hello from John');

  // A write on disk (like an AI over SSH) refreshes Stef's clean tab live.
  writeFileSync(join(repo, 'hello.txt'), 'Changed on disk');
  await expect(stef.locator('.view-lines')).toContainText('Changed on disk');

  // A dirty tab gets the conflict banner instead; Compare opens the diff; Reload takes disk.
  await stef.locator('.monaco-editor').first().click();
  await expect(stef.locator('.monaco-editor.focused')).toBeVisible();
  await stef.keyboard.press('End');
  await stef.keyboard.type(' + my edit');
  writeFileSync(join(repo, 'hello.txt'), 'Changed again');
  await expect(stef.getByText('This file changed on disk.')).toBeVisible();
  await stef.getByRole('button', { name: 'Compare' }).click();
  await expect(stef.locator('.monaco-diff-editor')).toBeVisible();
  await stef.getByRole('button', { name: 'Reload' }).click();
  await expect(stef.locator('.view-lines')).toContainText('Changed again');
  await expect(stef.getByText('This file changed on disk.')).toBeHidden();

  // A new file on disk appears in John's tree; quick-open finds it.
  writeFileSync(join(repo, 'notes.md'), '# notes');
  await expect(john.getByRole('treeitem', { name: 'notes.md' })).toBeVisible();
  await john.keyboard.press('Control+P');
  await john.getByLabel('Go to file').fill('note');
  await john.getByLabel('Go to file').press('Enter');
  await expect(john.getByRole('tab', { name: 'notes.md' })).toBeVisible();
  await expect(john.locator('.view-lines')).toContainText('# notes');
});

test('file links in chat open the file at that line', async ({ browser }) => {
  const john = await as(browser, 'john@example.com');
  const repo = await createTable(john, `links ${Date.now()}`);
  writeFileSync(
    join(repo, 'app.py'),
    Array.from({ length: 60 }, (_, i) => `line_${i + 1} = ${i + 1}`).join('\n'),
  );
  await john.getByPlaceholder(/Message the table/).fill('look at `app.py:50`');
  await john.getByPlaceholder(/Message the table/).press('Enter');
  await john.getByRole('button', { name: 'app.py:50' }).click();
  await expect(john.getByRole('tab', { name: 'app.py' })).toBeVisible();
  await expect(john.locator('.view-lines')).toContainText('line_50 = 50');
});

test('Run setup goes through the mailbox and shows the runner result', async ({ browser }) => {
  const { mkdirSync, readdirSync } = await import('node:fs');
  const john = await as(browser, 'john@example.com');
  const repo = await createTable(john, `setup ${Date.now()}`);
  mkdirSync(join(repo, '.junto'));
  writeFileSync(join(repo, '.junto', 'setup.sh'), 'echo hi\n');
  await john.getByRole('button', { name: /Run setup/ }).click();
  await expect(john.getByText('⏳ Setup requested by John…')).toBeVisible();

  // Play the workspace runner: take the request, write status + output.
  const setupDir = join(repo, '..', '.junto-runtime', 'setup');
  // Requests pile up in dev (no runner deletes them): take the one for this table.
  const slug = repo.slice(repo.lastIndexOf('/') + 1);
  const req = readdirSync(join(setupDir, 'requests'))
    .filter((f) => f.endsWith('.json'))
    .map(
      (f) =>
        JSON.parse(readFileSync(join(setupDir, 'requests', f), 'utf8')) as {
          id: string;
          table: string;
        },
    )
    .find((r) => r.table === slug)!;
  const runDir = join(setupDir, 'runs', req.id);
  mkdirSync(runDir, { recursive: true });
  const status = (s: object) =>
    writeFileSync(
      join(runDir, 'status.json'),
      JSON.stringify({
        id: req.id,
        table: req.table,
        reason: 'manual',
        startedAt: Date.now() - 3000,
        ...s,
      }),
    );
  writeFileSync(
    join(runDir, 'output.log'),
    '\u001b[32minstalled redis\u001b[0m\n<b>not html</b>\n',
  );
  status({ state: 'succeeded', exitCode: 0, endedAt: Date.now() });

  await expect(john.getByText(/✅ Setup succeeded in \d+ s/)).toBeVisible();
  await expect(john.getByText('⏳ Setup requested by John…')).toBeHidden(); // same message, updated
  await john.getByText('Output').click();
  await expect(john.locator('pre', { hasText: 'installed redis' })).toContainText(
    '<b>not html</b>',
  );
  await expect(
    john.getByRole('button', { name: 'Run setup' }).locator('.lucide-circle-check'),
  ).toBeVisible();
});
