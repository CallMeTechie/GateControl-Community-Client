'use strict';

const fs = require('fs');
const path = require('path');

// The kill switch after a crash: it goes on blocking, the app connects again, and without a VPN the window offers the way out.
// The firewall is a fake (support/app-hooks.js); what runs beside the app: test/block-exit.test.js and the job "Notausgang".
// Screenshots in both themes, wide and narrow (GC_SHOTS_DIR).

const { test, expect } = require('./support/fixtures');
const { setupWithApiKey } = require('./support/ui');

const stateFile = (dir) => path.join(dir, 'userData', 'killswitch-state.json');
const blocks = (at = Date.now()) => JSON.stringify({ version: 1, engaged: true, rules: [], specs: {}, savedPolicy: null, blocking: true, complete: true, updatedAt: new Date(at).toISOString() });

async function shots(page, name) {
  const dir = process.env.GC_SHOTS_DIR || test.info().outputPath();
  for (const theme of ['hell', 'dunkel']) {
    await page.evaluate((t) => (t === 'hell' ? document.documentElement.setAttribute('data-theme', 'light') : document.documentElement.removeAttribute('data-theme')), theme);
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(dir, `${name}-${theme}.png`) });
  }
}

/** Set up, with a configuration and the kill switch on; then the app is gone. */
async function setUp(launchApp, mock, config = {}) {
  const first = await launchApp();
  await setupWithApiKey(first.page, mock);
  await first.page.evaluate((c) => Promise.all(Object.entries({ 'tunnel.killSwitch': true, ...c }).map(([k, v]) => window.gatecontrol.config.set(k, v))), config);
  fs.mkdirSync(path.join(first.dir, 'userData', 'wireguard'), { recursive: true });
  const conf = path.join(first.dir, 'userData', 'wireguard', 'gatecontrol0.conf');
  // the app may have written it already
  try { fs.writeFileSync(conf, mock.config || '[Interface]\n', { flag: 'wx', mode: 0o600 }); } catch (err) { if (err.code !== 'EEXIST') throw err; }
  // gone without an orderly end, as in a crash; killed from outside, Windows keeps its lock for a moment
  await first.app.evaluate(({ app }) => { setTimeout(() => app.exit(1), 50); });
  await first.exited;
  return first.dir;
}
/** What the app has done since this start */
const since = (events, n) => () => events().slice(n).map((e) => e.type);
const count = (dir) => { try { return fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } };
const again = async (launchApp, dir, more = {}) => { const n = count(dir); const r = await launchApp({ again: dir, ...more }); return { ...r, types: since(r.events, n) }; };

test('a crash while it blocked: it opens nothing, connects by itself, and without a VPN the person can unblock the internet', async ({ launchApp, mock }) => {
  const dir = await setUp(launchApp, mock, { 'tunnel.autoConnect': false });
  fs.writeFileSync(stateFile(dir), blocks());
  const { app, page, types } = await again(launchApp, dir, { state: { leftBlocked: true }, args: ['--after-crash'] });
  await page.evaluate(() => window.gatecontrol.locale.set('de'));
  const dialog = page.locator('#crash-dialog');
  await expect(dialog).toBeVisible({ timeout: 30000 });
  await expect(dialog).toContainText('bleibt das Internet gesperrt');
  expect(types()).not.toContain('killswitch.disable');
  expect(types()).not.toContain('killswitch.recover');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900));
  await shots(page, 'absturz-breit');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(940, 760));
  await shots(page, 'absturz-schmal');

  await page.locator('#crash-free').click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => types()).toContain('killswitch.disable');
  // the setting stays, and it blocks again as soon as the VPN stands
  const get = (k) => page.evaluate((key) => window.gatecontrol.config.get(key), k);
  expect(await get('tunnel.killSwitch')).toBe(true);
  const before = types().filter((x) => x === 'killswitch.enable').length;
  await app.evaluate(() => { globalThis.__gcE2E.noHandshake = true; globalThis.__gcE2E.tunnel = 'works'; });
  await page.waitForTimeout(1500); // a click right after the button has changed its meaning does not count
  await page.locator('#connect-btn').click();
  await expect.poll(() => types().filter((x) => x === 'wg.stats').length).toBeGreaterThan(3);
  expect(types().filter((x) => x === 'killswitch.enable').length).toBe(before);
  await app.evaluate(() => { globalThis.__gcE2E.noHandshake = false; });
  await expect.poll(() => types().filter((x) => x === 'killswitch.enable').length, { timeout: 30000 }).toBeGreaterThan(before);
  // the server is told that somebody unblocked it
  await expect.poll(() => mock.requests.some((r) => r.method === 'POST' && r.path === '/api/v1/client/killswitch/freed')).toBe(true);
});

test('kept blocked: the window does not ask again, and the VPN comes back', async ({ launchApp, mock }) => {
  const dir = await setUp(launchApp, mock);
  fs.writeFileSync(stateFile(dir), blocks());
  const { app, page, types } = await again(launchApp, dir, { state: { leftBlocked: true } });
  const dialog = page.locator('#crash-dialog');
  await expect(dialog).toBeVisible({ timeout: 30000 });
  await page.locator('#crash-keep').click();
  await expect(dialog).toBeHidden();
  await app.evaluate(() => { globalThis.__gcE2E.tunnel = 'works'; });
  await expect.poll(() => app.evaluate(() => JSON.stringify(globalThis.__gcE2E.toasts || [])), { timeout: 40000 }).toMatch(/war abgestürzt|had crashed/);
  // asked for in the moment in which the VPN came back: it stays as it is
  expect(await page.evaluate(() => window.gatecontrol.freeInternet())).toEqual({ ok: false, late: true });
  expect(types()).not.toContain('killswitch.disable');
  expect(await page.evaluate(() => window.gatecontrol.tunnel.getStatus())).toMatchObject({ connected: true, blocking: true });
  await expect(dialog).toBeHidden();
});

test('unblocking does not work: it says so and stays, until the VPN is back', async ({ launchApp, mock }) => {
  const dir = await setUp(launchApp, mock);
  fs.writeFileSync(stateFile(dir), blocks());
  const { app, page } = await again(launchApp, dir, { state: { leftBlocked: true } });
  const dialog = page.locator('#crash-dialog');
  await expect(dialog).toBeVisible({ timeout: 30000 });
  await app.evaluate(() => { globalThis.__gcE2E.killSwitchStuck = 'blocking'; });
  await page.locator('#crash-free').click();
  await expect(page.locator('#crash-err')).toBeVisible({ timeout: 20000 });
  await expect(dialog).toBeVisible();
  await app.evaluate(() => { globalThis.__gcE2E.killSwitchStuck = null; globalThis.__gcE2E.tunnel = 'works'; });
  await page.evaluate(() => { window.gatecontrol.tunnel.connect(); });
  await expect(dialog).toBeHidden({ timeout: 30000 });
});

// the counter-check: no crash, no such start
for (const [what, prepare] of [
  ['the block was lifted', (dir) => fs.rmSync(stateFile(dir), { force: true })],
  ['the kill switch is off', (dir) => fs.writeFileSync(stateFile(dir), blocks())],
]) {
  test(`no crash (${what}): as ever`, async ({ launchApp, mock }) => {
    const dir = await setUp(launchApp, mock, { 'tunnel.autoConnect': false, ...(what.includes('off') ? { 'tunnel.killSwitch': false } : {}) });
    prepare(dir);
    const { page, types } = await again(launchApp, dir);
    await page.waitForTimeout(3000);
    expect(types()).not.toContain('wg.connect');
    expect(types()).not.toContain('killswitch.enable');
    await expect(page.locator('#crash-dialog')).toBeHidden();
    expect(await page.evaluate(() => window.gatecontrol.freeInternet())).toEqual({ ok: false, late: true });
  });
}
