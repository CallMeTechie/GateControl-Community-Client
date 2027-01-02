'use strict';

const fs = require('fs');
const path = require('path');

// The kill switch in the window: the switch shows what the person wants, the status bar says where that differs from what is
// so (the firewall is a fake, support/app-hooks.js). After an error a notification says whether it still blocks.

const { test, expect } = require('./support/fixtures');
const { openSettingsTab, setupWithApiKey } = require('./support/ui');

test.describe('kill switch', () => {
  test('on without a tunnel does not block yet; off', async ({ launchApp }) => {
    const { page } = await launchApp();
    const sw = page.locator('#killswitch-quick');
    const bar = page.locator('#sb-ks');
    await expect(bar).toHaveText(/Kill-Switch aus|Kill switch off/);
    await sw.locator('xpath=..').click();
    await expect(sw).toBeChecked();
    await expect(bar).toHaveText(/an, sperrt gerade nicht|on, not blocking now/);
    await sw.locator('xpath=..').click();
    await expect(sw).not.toBeChecked();
    await expect(bar).toHaveText(/Kill-Switch aus|Kill switch off/);
  });

  for (const so of ['blocking', 'open']) {
    test(`off does not work completely, ${so}: the switch follows, a notification says it`, async ({ launchApp }) => {
      const { app, page } = await launchApp();
      const sw = page.locator('#killswitch-quick');
      const toasts = () => app.evaluate(() => JSON.stringify(globalThis.__gcE2E.toasts || []));
      await sw.locator('xpath=..').click();
      await expect(sw).toBeChecked();
      await app.evaluate((_e, v) => { globalThis.__gcE2E.killSwitchStuck = v; }, so);
      await sw.locator('xpath=..').click();
      if (so === 'blocking') {
        await expect.poll(toasts).toMatch(/sperrt weiter|still blocks/);
        await expect(sw).toBeChecked();
        await expect(page.locator('#sb-ks')).toHaveText(/^(Kill-Switch an|Kill switch on)$/);
      } else {
        await expect.poll(toasts).toMatch(/sperrt nicht mehr|no longer blocks/);
        await expect(sw).not.toBeChecked();
        await expect(page.locator('#sb-ks')).toHaveText(/Kill-Switch aus|Kill switch off/);
      }
      const wanted = () => page.evaluate(() => window.gatecontrol.config.get('tunnel.killSwitch'));
      await expect.poll(wanted).toBe(so === 'blocking');
      // the page is loaded again: the same
      await app.evaluate(() => { globalThis.__gcE2E.killSwitchStuck = null; });
      await page.reload();
      await openSettingsTab(page, 'conn');
      await expect(page.locator('#killswitch-toggle')).toBeChecked({ checked: so === 'blocking' });
    });
  }

  test('off, and GateControl Pro goes on blocking: a notification says so and how to unblock it there', async ({ launchApp }) => {
    const { app, page } = await launchApp();
    const sw = page.locator('#killswitch-quick');
    await sw.locator('xpath=..').click();
    await expect(sw).toBeChecked();
    await app.evaluate(() => { globalThis.__gcE2E.otherBlocks = true; });
    await sw.locator('xpath=..').click();
    await expect(sw).not.toBeChecked();
    await expect.poll(() => app.evaluate(() => JSON.stringify(globalThis.__gcE2E.toasts || []))).toMatch(/GateControl Pro (sperrt das Internet weiter|goes on blocking)/);
  });

  // on Windows a virus scanner can hold the settings file: here a folder stands in its place, nothing can be written over it
  test('the settings file is held: the app goes on, „on“ does not count, other settings are written later', async ({ launchApp, mock }) => {
    const { app, page, dir } = await launchApp();
    await setupWithApiKey(page, mock);
    const file = path.join(dir, 'userData', 'gatecontrol-config.json');
    const aside = `${file}.aside`;
    const get = (key) => page.evaluate((k) => window.gatecontrol.config.get(k), key);
    const blocking = () => app.evaluate(() => JSON.stringify(globalThis.__gcE2E.toasts || []));
    fs.renameSync(file, aside);
    fs.mkdirSync(file);
    await page.evaluate(() => window.gatecontrol.config.set('app.theme', 'light'));
    expect(await get('app.theme')).toBe('light');
    await page.locator('.nav-btn[data-page="status"]').click();
    const sw = page.locator('#killswitch-quick');
    await sw.locator('xpath=..').click();
    await expect.poll(blocking, { timeout: 15000 }).toMatch(/ließ sich nicht einschalten|could not be turned on/);
    await expect(sw).not.toBeChecked();
    expect(await get('tunnel.killSwitch')).toBe(false);
    // free again
    fs.rmdirSync(file);
    fs.renameSync(aside, file);
    const old = fs.readFileSync(file, 'hex');
    await expect.poll(() => fs.readFileSync(file, 'hex') !== old, { timeout: 30000 }).toBe(true);
    expect(await get('app.theme')).toBe('light');
    expect(await get('server.url')).toBe(mock.url);
    await sw.locator('xpath=..').click();
    await expect(sw).toBeChecked();
    await expect.poll(() => get('tunnel.killSwitch')).toBe(true);
  });

  test('the settings file is held when the app starts: it waits, and nothing is missing', async ({ launchApp, mock }) => {
    const first = await launchApp();
    await setupWithApiKey(first.page, mock);
    await first.page.evaluate(() => window.gatecontrol.config.set('app.theme', 'light'));
    await first.app.evaluate(({ app }) => { app.isQuitting = true; app.quit(); }).catch(() => {});
    await first.exited;
    const file = path.join(first.dir, 'userData', 'gatecontrol-config.json');
    const log = path.join(first.dir, 'userData', 'logs', 'main.log');
    const waits = () => /cannot be opened just now/.test(fs.readFileSync(log, 'utf8'));
    expect(waits()).toBe(false);
    fs.renameSync(file, `${file}.aside`);
    fs.mkdirSync(file);
    let waited = false;
    const free = setInterval(() => {
      if (!waits()) return;
      waited = true;
      clearInterval(free);
      fs.rmdirSync(file);
      fs.renameSync(`${file}.aside`, file);
    }, 50);
    try {
      const { page } = await launchApp({ again: first.dir });
      expect(waited).toBe(true);
      expect(await page.evaluate(() => window.gatecontrol.config.get('app.theme'))).toBe('light');
      expect(await page.evaluate(() => window.gatecontrol.config.get('server.url'))).toBe(mock.url);
    } finally { clearInterval(free); }
  });
});
