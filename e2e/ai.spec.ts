import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';

const HELPER_DIR = join(import.meta.dirname, '..', 'packages', 'helper');

/** Start the real helper (tsx) against the dev server, with the fake claude replaying a fixture. */
function startHelper(env: Record<string, string> = {}): ChildProcess {
  const home = mkdtempSync(join(tmpdir(), 'junto-helper-e2e-'));
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      serverUrl: 'http://127.0.0.1:3000',
      sshAlias: 'junto-fixture-ws',
      workspaceHost: 'junto-fixture-ws',
      claudePath: join(HELPER_DIR, 'test', 'fake-claude.mjs'),
      devAs: 'john@example.com',
    }),
  );
  return spawn('pnpm', ['exec', 'tsx', 'src/cli.ts', 'helper', 'run'], {
    cwd: HELPER_DIR,
    detached: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      JUNTO_HOME: home,
      FAKE_CLAUDE_FIXTURE: join(HELPER_DIR, 'test', 'fixtures', 'ssh.jsonl'),
      FAKE_CLAUDE_DELAY_MS: '20',
      ...env,
    },
  });
}
const stop = (p: ChildProcess) => {
  try {
    process.kill(-p.pid!, 'SIGTERM');
  } catch {
    // already gone
  }
};

async function as(browser: Browser, login: string): Promise<Page> {
  const page = await (
    await browser.newContext({ viewport: { width: 1500, height: 900 } })
  ).newPage();
  await page.goto(`/api/dev/as/${login}`);
  await expect(page.getByText('Tables', { exact: true })).toBeVisible({ timeout: 45_000 });
  await expect(page.getByTitle('live updates: open')).toBeVisible();
  return page;
}

/** John's AI status row in the people list (name and status are separate spans). */
const johnsAi = (page: Page) =>
  page.locator('[data-testid^="ai-status-"]', { hasText: "John's Claude" });

async function tagJohnsClaude(page: Page, text: string) {
  const box = page.getByPlaceholder(/Message the table/);
  await box.click();
  await box.pressSequentially("@John's");
  await page.getByRole('option', { name: /John's Claude/ }).click();
  await box.pressSequentially(text);
  await box.press('Enter');
}

test('tagging your AI runs it through the helper: streamed reply, activity, usage, notes', async ({
  browser,
}) => {
  const helper = startHelper();
  try {
    const john = await as(browser, 'john@example.com');
    await expect(johnsAi(john)).toContainText('idle', { timeout: 30_000 });
    const name = `ai ${Date.now()}`;
    await john.getByRole('button', { name: 'New table' }).click();
    await john.getByPlaceholder('Table name').fill(name);
    await john.getByRole('button', { name: 'Create with empty repo' }).click();
    await expect(john.getByRole('heading', { name })).toBeVisible();

    await tagJohnsClaude(john, 'run echo hi');
    await expect(john.getByText(/could not be resolved/)).toBeVisible({ timeout: 20_000 });
    await expect(john.getByText(/\$0\.0009 · 2 turns/)).toBeVisible();
    await john.getByText('1 step').click();
    await expect(john.getByText('ran: echo hi')).toBeVisible();
    await john.getByText('ran: echo hi').click();
    await expect(john.locator('pre', { hasText: 'Could not resolve hostname' })).toBeVisible();

    // Stef can't run John's AI: a note, no run.
    const stef = await as(browser, 'stef@example.com');
    await stef.getByRole('button', { name }).click();
    await tagJohnsClaude(stef, 'do something');
    await expect(stef.getByText("Only John can run John's Claude.")).toBeVisible();
  } finally {
    stop(helper);
  }
});

test('Stop cancels a running AI, and a stopped helper shows offline', async ({ browser }) => {
  const helper = startHelper({
    FAKE_CLAUDE_FIXTURE: join(HELPER_DIR, 'test', 'fixtures', 'simple.jsonl'),
    FAKE_CLAUDE_HANG: '1',
    FAKE_CLAUDE_DELAY_MS: '50',
  });
  const john = await as(browser, 'john@example.com');
  try {
    await expect(johnsAi(john)).toContainText('idle', { timeout: 30_000 });
    const name = `stop ${Date.now()}`;
    await john.getByRole('button', { name: 'New table' }).click();
    await john.getByPlaceholder('Table name').fill(name);
    await john.getByRole('button', { name: 'Create with empty repo' }).click();
    await expect(john.getByRole('heading', { name })).toBeVisible();
    await tagJohnsClaude(john, 'say hello');
    await john.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(john.getByText('⏹ Stopped.')).toBeVisible({ timeout: 15_000 });
    await expect(johnsAi(john)).toContainText('idle');
  } finally {
    stop(helper);
  }
  await expect(johnsAi(john).locator('span[title="offline"]')).toBeVisible({ timeout: 15_000 });
  await tagJohnsClaude(john, 'are you there?');
  await expect(john.getByText("John's Claude is offline. John, start your helper.")).toBeVisible();
});

test('/new: archived session and a fresh one in the drawer, no handoff summary', async ({
  browser,
}) => {
  const helper = startHelper();
  try {
    const john = await as(browser, 'john@example.com');
    await expect(johnsAi(john)).toContainText('idle', { timeout: 30_000 });
    const name = `handoff ${Date.now()}`;
    await john.getByRole('button', { name: 'New table' }).click();
    await john.getByPlaceholder('Table name').fill(name);
    await john.getByRole('button', { name: 'Create with empty repo' }).click();
    await expect(john.getByRole('heading', { name })).toBeVisible();
    await tagJohnsClaude(john, 'run echo hi');
    await expect(john.getByText(/\$0\.0009 · 2 turns/)).toBeVisible({ timeout: 20_000 });

    await john.getByPlaceholder(/Message the table/).fill('/new');
    await john.getByPlaceholder(/Message the table/).press('Enter');
    await expect(john.getByText("John started a new session for John's Claude:")).toBeVisible({
      timeout: 20_000,
    });
    // /new carries no handoff summary (only /compress does): the AI just sees the chat from here.
    await expect(john.getByText('Handoff summary', { exact: true })).toHaveCount(0);

    await john.getByPlaceholder(/Message the table/).fill('/sessions');
    await john.getByPlaceholder(/Message the table/).press('Enter');
    const drawer = john.getByRole('dialog', { name: 'Sessions' });
    await expect(drawer.getByText('active')).toHaveCount(1);
    await expect(drawer.getByText('archived')).toHaveCount(1);
    await expect(drawer.getByRole('button', { name: 'Resume' })).toBeVisible();
  } finally {
    stop(helper);
  }
});

test('chat shows only recent history after compression until Show more is pressed', async ({
  browser,
}) => {
  const helper = startHelper();
  try {
    const john = await as(browser, 'john@example.com');
    await expect(johnsAi(john)).toContainText(/idle|error/);
    const name = `compressed history ${Date.now()}`;
    await john.getByRole('button', { name: 'New table' }).click();
    await john.getByPlaceholder('Table name').fill(name);
    await john.getByPlaceholder('Table name').press('Enter');
    await expect(john.getByRole('heading', { name })).toBeVisible();
    await tagJohnsClaude(john, 'older chat to load');
    const older = john.getByRole('paragraph').filter({ hasText: 'older chat to load' });
    await expect(older).toBeVisible();
    await expect(john.getByText(/could not be resolved/)).toBeVisible();
    await expect(johnsAi(john)).toContainText('idle');
    const composer = john.getByPlaceholder(/Message the table/);
    await composer.fill('older long message ' + 'line\n'.repeat(150));
    await Promise.all([
      john.waitForResponse(
        (response) =>
          response.url().endsWith('/messages') &&
          response.request().method() === 'POST' &&
          response.ok(),
      ),
      composer.press('Enter'),
    ]);
    await composer.fill('recent chat to keep');
    await composer.press('Enter');
    const recent = john.getByRole('paragraph').filter({ hasText: 'recent chat to keep' });
    await expect(recent).toBeVisible();

    await john.setViewportSize({ width: 375, height: 740 });
    await john.getByRole('button', { name: 'Whisper', exact: true }).click();
    const panel = john.getByRole('dialog', { name: 'Whisper' });
    const box = panel.getByRole('textbox', { name: 'Whisper' });
    await box.fill('/compress');
    await box.press('Enter');
    await expect(panel.getByText(/compressed John's Claude's session/)).toBeVisible();
    await panel.getByRole('button', { name: 'Close' }).click();
    await expect(older).toHaveCount(0);
    await expect(recent).toBeVisible();
    await john.reload();
    await expect(recent).toBeVisible();
    const showMore = john.getByRole('button', { name: 'Show more', exact: true });
    await expect(showMore).toBeVisible();
    await expect(older).toHaveCount(0);
    await showMore.click();
    await expect(older).toBeVisible();
  } finally {
    stop(helper);
  }
});
