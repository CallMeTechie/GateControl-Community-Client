'use strict';

// The kill switch in the window: the switch shows what the person wants, the status bar says where that differs from what is
// so (the firewall is a fake, support/app-hooks.js). After an error a notification says whether it still blocks.

const { test, expect } = require('./support/fixtures');
const { openSettingsTab } = require('./support/ui');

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
});
