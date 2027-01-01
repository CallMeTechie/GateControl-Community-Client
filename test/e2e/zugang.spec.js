'use strict';

// Another access is set up, and what the app says about it.

const { test, expect } = require('./support/fixtures');
const { setupWithApiKey } = require('./support/ui');

const german = async (page) => { await page.evaluate(() => window.gatecontrol.locale.set('de')); await page.reload(); };
const setup = (page, mock, apiKey) => page.evaluate((o) => window.gatecontrol.server.setup(o), { url: mock.url, apiKey });
const toasts = (app) => app.evaluate(() => globalThis.__gcE2E.toasts.map((x) => x.text));

test('the server redirects to another address: the overview names it as text and leads to the settings', async ({ launchApp, mock }, ti) => {
  const { app, page } = await launchApp();
  await setupWithApiKey(page, mock);
  await german(page);
  const banner = page.locator('#redirect-banner');
  await expect(banner).toBeHidden();
  mock.setRedirect('https://gate.example.com');
  await app.evaluate(() => globalThis.__gcE2E.apiClient.ping().catch(() => {}));
  await expect(banner).toBeVisible();
  await expect(page.locator('#redirect-text')).toContainText('https://gate.example.com');
  await expect(banner.locator('a')).toHaveCount(0);
  await page.screenshot({ path: ti.outputPath('umleitung.png') });
  await page.reload();
  await expect(banner).toBeVisible();
  await page.locator('#redirect-settings').click();
  await expect(page.locator('#page-settings')).toHaveClass(/active/);
  await expect(page.locator('#server-url')).toBeVisible();
  // set up again: what the server before said is gone
  mock.setRedirect(null);
  expect((await setup(page, mock, mock.token)).success).toBe(true);
  await expect.poll(() => page.evaluate(() => window.gatecontrol.tunnel.getStatus().then((s) => s.redirectedTo))).toBe(null);
  await expect(banner).toBeHidden();
});

test('the server only became https: after a restart it is the same server for what was stored before', async ({ launchApp, mock }) => {
  const one = await launchApp();
  await setupWithApiKey(one.page, mock);
  await one.app.evaluate((_e, url) => globalThis.__gcE2E.apiClient.onHttps({ url, before: 'http://127.0.0.1' }), mock.url);
  await one.app.evaluate(({ app }) => app.exit(0)).catch(() => {});
  await one.exited;
  const { app, page } = await launchApp({ again: one.dir });
  const known = () => app.evaluate(() => { const c = globalThis.__gcE2E.apiClient; return [c.serverUrl, c.scopeUrl, String(c.peerId)]; });
  expect(await known()).toEqual([mock.url, 'http://127.0.0.1', String(mock.peerId)]);
  // another access: both go together
  mock.addToken('gc_e2e_other');
  expect((await setup(page, mock, 'gc_e2e_other')).success).toBe(true);
  expect((await known()).slice(0, 2)).toEqual([mock.url, null]);
});

test('chat messages that wait when another access is set up: how many is said once, not what', async ({ launchApp, mock }) => {
  mock.setMessenger();
  const { app, page } = await launchApp();
  await setupWithApiKey(page, mock);
  await german(page);
  await app.evaluate(() => { globalThis.__gcE2E.messenger.outbox.emit('dropped', { count: 3 }); });
  await expect.poll(async () => (await toasts(app)).filter((x) => /3 Chat-Nachrichten wurden nicht gesendet/.test(x)).length).toBe(1);
  expect((await page.evaluate(() => window.gatecontrol.chat.status())).dropped).toBeUndefined();
});
