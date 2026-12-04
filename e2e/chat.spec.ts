import { expect, test, type Browser, type Page } from '@playwright/test';

async function as(browser: Browser, login: string): Promise<Page> {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`/api/dev/as/${login}`); // sets the dev identity cookie, redirects to /
  // The first load of a cold dev server pre-bundles dependencies.
  await expect(page.getByText('Tables', { exact: true })).toBeVisible({ timeout: 45_000 });
  // Live updates connected, so no WebSocket event is missed.
  await expect(page.getByTitle('live updates: open')).toBeVisible();
  return page;
}

test('two people chat live with mentions, replies, typing and unread', async ({ browser }) => {
  const table = `smoke ${Date.now()}`;
  const john = await as(browser, 'john@example.com');
  const stef = await as(browser, 'stef@example.com');

  // John creates a table.
  await john.getByRole('button', { name: 'New table' }).click();
  await john.getByPlaceholder('Table name').fill(table);
  await john.getByPlaceholder('Table name').press('Enter');
  await expect(john.getByRole('heading', { name: table })).toBeVisible();

  // Stef sees it after a reload (table list is fetched), and opens a different table state.
  await stef.reload();
  await expect(stef.getByTitle('live updates: open')).toBeVisible();
  await stef.getByRole('button', { name: table }).click();
  await expect(stef.getByRole('heading', { name: table })).toBeVisible();

  // Typing indicator reaches Stef.
  const johnBox = john.getByPlaceholder(/Message the table/);
  await johnBox.pressSequentially('hello ');
  await expect(stef.getByText('John is typing…')).toBeVisible();

  // Mention autocomplete inserts a token that renders as a chip on both sides.
  await johnBox.pressSequentially('@Stef');
  await expect(john.getByRole('option', { name: /Stef's Claude/ })).toBeVisible();
  await john.getByRole('option', { name: /^@ Stef person$/ }).click();
  await johnBox.pressSequentially('look at **this**');
  await johnBox.press('Enter');
  for (const p of [john, stef]) {
    await expect(p.locator('strong', { hasText: 'this' })).toBeVisible();
    await expect(p.getByText('@Stef', { exact: true })).toBeVisible();
  }
  await expect(stef.getByText('John is typing…')).toBeHidden();

  // Stef replies; John sees the reply quote live.
  await stef.getByText('look at').hover();
  await stef.getByRole('button', { name: 'Reply' }).click();
  await stef.getByPlaceholder(/Message the table/).fill('```ts\nconst ok = true;\n```');
  await stef.getByPlaceholder(/Message the table/).press('Enter');
  await expect(john.locator('code.hljs')).toContainText('const ok = true;');
  await expect(john.getByText(/hello @Stef look at/)).toHaveCount(2); // original + reply quote

  // Unread: John switches away, Stef posts, John's table shows a badge.
  await john.getByRole('button', { name: 'New table' }).click();
  await john.getByPlaceholder('Table name').fill(`${table} other`);
  await john.getByPlaceholder('Table name').press('Enter');
  // Wait until John has really left the table, or the message is (correctly) read on arrival.
  await expect(john.getByRole('heading', { name: `${table} other` })).toBeVisible();
  await stef.getByPlaceholder(/Message the table/).fill('are you there?');
  await stef.getByPlaceholder(/Message the table/).press('Enter');
  const tableButton = john.getByRole('button', { name: new RegExp(`^${table}\\s*1$`) });
  await expect(tableButton).toBeVisible();
  await tableButton.click();
  await expect(john.getByText('New', { exact: true })).toBeVisible();
  await expect(john.getByText('are you there?')).toBeVisible();

  // Presence: both online in the people list.
  await expect(john.locator('span[title="online"]')).toHaveCount(2);
});

test('chat loads a thumbnail on a phone and opens the original on click', async ({ browser }) => {
  const page = await as(browser, 'john@example.com');
  const table = `thumbnails ${Date.now()}`;
  await page.getByRole('button', { name: 'New table' }).click();
  await page.getByPlaceholder('Table name').fill(table);
  await page.getByPlaceholder('Table name').press('Enter');
  await expect(page.getByRole('heading', { name: table })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 700 });
  const encoded = await page.evaluate<string>(`(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1600;
    canvas.height = 800;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#7357ff';
    ctx.fillRect(0, 0, 1600, 800);
    return canvas.toDataURL().split(',')[1];
  })()`);
  const originalRequests: string[] = [];
  page.context().on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/uploads/') && !url.search)
      originalRequests.push(url.pathname);
  });
  const response = page.waitForResponse((res) => new URL(res.url()).search === '?thumbnail=1');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'chat-screenshot.png',
    mimeType: 'image/png',
    buffer: Buffer.from(encoded, 'base64'),
  });
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  expect((await response).headers()['content-type']).toBe('image/webp');
  const thumbnail = page.getByRole('img', { name: 'chat-screenshot.png' });
  await expect(thumbnail).toHaveJSProperty('naturalWidth', 448);
  expect((await thumbnail.boundingBox())!.width).toBeLessThan(375);
  expect(originalRequests).toEqual([]);
  const popup = page.waitForEvent('popup');
  await thumbnail.click();
  const full = await popup;
  await full.waitForLoadState();
  expect(new URL(full.url()).search).toBe('');
  expect(originalRequests).toEqual([new URL(full.url()).pathname]);
});

test('whisper mentions suggest your own AIs on a phone', async ({ browser }) => {
  const stef = await as(browser, 'stef@example.com');
  await stef.close();
  const john = await as(browser, 'john@example.com');
  const agent = await john.request.post('/api/me/agents', {
    data: { name: 'Whisper Reviewer', provider: 'claude' },
  });
  expect(agent.ok()).toBeTruthy();
  const { id } = (await agent.json()) as { id: string };
  try {
    const table = `whisper ${Date.now()}`;
    await john.getByRole('button', { name: 'New table' }).click();
    await john.getByPlaceholder('Table name').fill(table);
    await john.getByPlaceholder('Table name').press('Enter');
    await expect(john.getByRole('heading', { name: table })).toBeVisible();
    await john.setViewportSize({ width: 375, height: 700 });
    await john.getByRole('button', { name: 'Whisper', exact: true }).click();
    const panel = john.getByRole('dialog', { name: 'Whisper' });
    const input = panel.getByRole('textbox', { name: 'Whisper' });
    const options = panel.getByRole('listbox', { name: 'Your AIs' });
    await input.pressSequentially('@');
    await expect(options.getByRole('option', { name: /Stef/ })).toHaveCount(0);
    await expect(options.getByRole('option', { name: 'Whisper Reviewer' })).toBeVisible();
    expect((await options.boundingBox())!.width).toBeLessThan(375);
    await input.press('Escape');
    await expect(options).toBeHidden();
    await expect(panel).toBeVisible();
    await input.pressSequentially('Whisper');
    await input.press('Enter');
    await expect(input).toHaveValue('@Whisper Reviewer ');
    await input.pressSequentially('check this');
    await input.press('Enter');
    await expect(panel.getByText(/Whisper Reviewer is offline/)).toBeVisible();
    await expect(panel.getByText('@Whisper Reviewer', { exact: true })).toBeVisible();

    await panel.getByRole('button', { name: 'Close' }).click();
    const composer = john.getByPlaceholder(/Message the table/);
    await composer.pressSequentially('/w @Whisper');
    await john.getByRole('option', { name: /Whisper Reviewer/ }).click();
    await composer.pressSequentially('from the composer');
    await composer.press('Enter');
    await expect(panel.getByText('@Whisper Reviewer', { exact: true })).toHaveCount(2);
  } finally {
    await john.request.delete(`/api/me/agents/${id}`);
  }
});

test('archived tables disappear and can be restored', async ({ browser }) => {
  const john = await as(browser, 'john@example.com');
  const table = `archive ${Date.now()}`;
  await john.getByRole('button', { name: 'New table' }).click();
  await john.getByPlaceholder('Table name').fill(table);
  await john.getByPlaceholder('Table name').press('Enter');
  await expect(john.getByRole('heading', { name: table })).toBeVisible();
  await john.getByRole('button', { name: 'Table settings' }).click();
  john.once('dialog', (d) => void d.accept());
  await john.getByRole('button', { name: 'Archive table' }).click();
  await expect(john.getByRole('button', { name: new RegExp(table) })).toHaveCount(0);
  await john.getByRole('button', { name: 'Show archived' }).click();
  await expect(john.getByRole('button', { name: new RegExp(table) })).toBeVisible();
});
