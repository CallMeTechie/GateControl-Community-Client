'use strict';

const path = require('path');
const { test, expect, OFFERED_VERSION } = require('./support/fixtures');
const { setupWithApiKey, checkForUpdatesManually, updateBanner, updateInstallButton } = require('./support/ui');

const DOWNLOAD = (offer) => `/download/${offer.fileName}`;
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const VERSION_RE = new RegExp(escapeRegExp(OFFERED_VERSION));

/** Waits for the app to exit (installUpdate quits ~2 s after the launch: the installer is watched first). */
async function expectQuit(exited) {
  const code = await Promise.race([exited, new Promise((r) => setTimeout(() => r('timeout'), 20000))]);
  expect(code, 'app should quit after starting the installer').not.toBe('timeout');
}

function expectInstallerLaunched(events, offer) {
  // Started directly (spawn, detached, NSIS update mode), not through the shell.
  const launches = events.filter((e) => e.type === 'installer.spawn');
  expect(launches).toHaveLength(1);
  expect(events.filter((e) => e.type === 'shell.openPath')).toHaveLength(0);
  const [launch] = launches;
  expect(path.basename(launch.path)).toBe(offer.fileName);
  expect(launch.sha256).toBe(offer.sha256);
  expect(launch.args).toEqual(['--updated']);
  expect(launch.detached).toBe(true);
  const quitIdx = events.findIndex((e) => e.type === 'app.before-quit');
  expect(quitIdx, 'quit after the installer launch').toBeGreaterThan(events.indexOf(launch));
}

test.describe('signed auto-update', () => {
  test('scheduled check → banner → "Install" starts the verified installer and quits', async ({ launchApp, mock, offerUpdate }) => {
    const offer = offerUpdate('valid');
    const { page, exited, events, runScheduledUpdateCheck } = await launchApp();
    await setupWithApiKey(page, mock);

    await runScheduledUpdateCheck();
    await expect(updateBanner(page)).toBeVisible();
    await expect(updateBanner(page)).toContainText(VERSION_RE);
    expect(mock.count(DOWNLOAD(offer))).toBe(1);

    await updateInstallButton(page).click();
    await expectQuit(exited);
    expectInstallerLaunched(events(), offer);
  });

  test('scheduled check → tray entry → tray "install" starts the installer and quits', async ({ launchApp, mock, offerUpdate }) => {
    const offer = offerUpdate('valid');
    const { page, exited, events, runScheduledUpdateCheck, trayLabels, clickTrayItem } = await launchApp();
    await setupWithApiKey(page, mock);
    expect((await trayLabels()).some((l) => VERSION_RE.test(l))).toBe(false);

    await runScheduledUpdateCheck();
    await expect.poll(async () => (await trayLabels()).some((l) => VERSION_RE.test(l))).toBe(true);

    // Tray menus cannot be opened by Playwright; the recorded menu item's
    // click handler is the one the tray would run.
    expect(await clickTrayItem(escapeRegExp(OFFERED_VERSION))).toBe(true);
    await expectQuit(exited);
    expectInstallerLaunched(events(), offer);
  });

  test('manual check reports the downloaded update and its banner installs it', async ({ launchApp, mock, offerUpdate }) => {
    const offer = offerUpdate('valid');
    const { page, exited, events, runScheduledUpdateCheck } = await launchApp();
    await setupWithApiKey(page, mock);

    await runScheduledUpdateCheck();
    await expect(updateBanner(page)).toBeVisible();
    await page.locator('#update-banner .update-card-actions button').last().click(); // "later"
    await expect(updateBanner(page)).toBeHidden();

    await checkForUpdatesManually(page);
    await expect(page.locator('#update-check-result')).toContainText(VERSION_RE);
    await expect(updateBanner(page)).toBeVisible();

    await updateInstallButton(page).click();
    await expectQuit(exited);
    expectInstallerLaunched(events(), offer);
  });

  // The installer starts the app again (--updated): as it was, whatever the settings say about an ordinary start.
  for (const was of [
    { what: 'connected', connected: true, back: true, hidden: true, settings: { 'tunnel.autoConnect': false, 'app.startMinimized': false } },
    { what: 'disconnected by the person', connected: false, back: false, hidden: false, settings: { 'tunnel.autoConnect': true, 'app.startMinimized': true } },
    { what: 'disconnected in the tray', connected: false, tray: true, back: false, hidden: true, settings: { 'tunnel.autoConnect': true, 'app.startMinimized': false } },
    { what: 'cancelled, the policy prescribes the kill switch', policy: true, cancelled: true, connected: false, back: false, blocked: true, hidden: true, settings: { 'tunnel.autoConnect': false, 'app.startMinimized': false } },
    { what: 'without a connection, blocked', connected: false, lost: true, back: true, hidden: true, settings: { 'tunnel.autoConnect': false, 'app.startMinimized': false } },
  ]) {
    test(`after the update the app is back: ${was.what}, window ${was.hidden ? 'hidden' : 'open'}`, async ({ launchApp, mock, offerUpdate }) => {
      test.setTimeout(120000);
      offerUpdate('valid');
      const one = await launchApp({ state: { tunnel: 'works' } });
      await setupWithApiKey(one.page, mock);
      await one.page.evaluate(async ([settings, on]) => {
        for (const [k, v] of Object.entries(settings)) await window.gatecontrol.config.set(k, v);
        await window.gatecontrol.killSwitch.toggle(true);
        await window.gatecontrol.tunnel[on ? 'connect' : 'disconnect']();
      }, [was.settings, was.connected || was.tray]);
      const status = (page) => page.evaluate(() => window.gatecontrol.tunnel.getStatus());
      await expect.poll(async () => (await status(one.page)).connected).toBe(!!(was.connected || was.tray));
      if (was.tray) expect(await one.clickTrayItem('^(Trennen|Disconnect)$')).toBe(true);
      await expect.poll(async () => (await status(one.page)).connected).toBe(was.connected);
      if (was.policy) {
        mock.setPolicy({ killSwitch: 'required', autoConnect: 'user', autostart: 'user', lockSettings: false, lockServer: false }, 'e2e0000000000071');
        await one.page.evaluate(() => window.gatecontrol.policy.refresh());
      }
      if (was.cancelled) {
        await one.app.evaluate(() => { globalThis.__gcE2E.noHandshake = true; });
        await one.page.evaluate(() => { window.gatecontrol.tunnel.connect(); });
        await expect.poll(async () => (await status(one.page)).blocking).toBe(true);
        await one.page.evaluate(() => window.gatecontrol.tunnel.disconnect());
        await expect.poll(async () => { const s = await status(one.page); return `${s.connected} ${s.blocking} ${s.status}`; }).toBe('false true disconnected');
      }
      if (was.lost) {
        await one.app.evaluate(() => { globalThis.__gcE2E.tunnel = null; });
        await one.page.evaluate(() => { window.gatecontrol.tunnel.connect(); });
        await expect.poll(async () => { const s = await status(one.page); return `${s.connected} ${s.blocking} ${s.status}`; }).toMatch(/^false true (error|disconnected|undefined)$/);
        await one.page.waitForTimeout(1000);
      }
      await one.runScheduledUpdateCheck();
      if (was.hidden) await one.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
      expect(await one.clickTrayItem(escapeRegExp(OFFERED_VERSION))).toBe(true);
      await expectQuit(one.exited);

      const visible = (app) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible());
      const two = await launchApp({ again: one.dir, state: { tunnel: 'works' }, args: ['--updated'], show: false });
      await two.page.waitForTimeout(6000); // connecting by itself starts after 2 s
      expect(await visible(two.app)).toBe(!was.hidden);
      expect(await status(two.page)).toMatchObject({ connected: was.back, blocking: was.blocked ?? was.back });
      await two.app.close();

      // once only: the next start is an ordinary one
      const three = await launchApp({ again: one.dir, state: { tunnel: 'works' }, args: ['--updated'], show: false });
      await three.page.waitForTimeout(6000);
      expect(await visible(three.app)).toBe(was.hidden);
      expect((await status(three.page)).connected).toBe(was.settings['tunnel.autoConnect']);
    });
  }

  test('the first start after the update breaks off: the next one still knows what was before', async ({ launchApp, mock, offerUpdate }) => {
    test.setTimeout(90000);
    offerUpdate('valid');
    const one = await launchApp({ state: { tunnel: 'works' } });
    await setupWithApiKey(one.page, mock);
    await one.page.evaluate(async () => {
      await window.gatecontrol.config.set('tunnel.autoConnect', false);
      await window.gatecontrol.tunnel.connect();
    });
    const connected = (page) => page.evaluate(async () => (await window.gatecontrol.tunnel.getStatus()).connected);
    await expect.poll(() => connected(one.page)).toBe(true);
    await one.runScheduledUpdateCheck();
    expect(await one.clickTrayItem(escapeRegExp(OFFERED_VERSION))).toBe(true);
    await expectQuit(one.exited);

    const broken = await launchApp({ again: one.dir, state: { startFails: true }, args: ['--updated'], window: false });
    expect(await broken.exited).toBe(1);
    const next = await launchApp({ again: one.dir, state: { tunnel: 'works' }, show: false }); // by hand
    await expect.poll(() => connected(next.page), { timeout: 15000 }).toBe(true);
    await next.app.close();
    const last = await launchApp({ again: one.dir, state: { tunnel: 'works' }, show: false });
    await last.page.waitForTimeout(4000);
    expect(await connected(last.page)).toBe(false);
  });

  test('a second start while the app is still ending does not use up what was before the update', async ({ launchApp, mock, offerUpdate }) => {
    test.setTimeout(90000);
    offerUpdate('valid');
    const one = await launchApp({ state: { tunnel: 'works' } });
    await setupWithApiKey(one.page, mock);
    await one.page.evaluate(async () => {
      await window.gatecontrol.config.set('tunnel.autoConnect', false);
      await window.gatecontrol.tunnel.connect();
    });
    const connected = (page) => page.evaluate(async () => (await window.gatecontrol.tunnel.getStatus()).connected);
    await expect.poll(() => connected(one.page)).toBe(true);
    await one.runScheduledUpdateCheck();
    await one.app.evaluate(({ app }) => { app.quit = () => { globalThis.wantsToEnd = true; }; });
    expect(await one.clickTrayItem(escapeRegExp(OFFERED_VERSION))).toBe(true);
    await expect.poll(() => one.app.evaluate(() => globalThis.wantsToEnd === true), { timeout: 20000 }).toBe(true);
    for (const args of [[], ['--updated']]) expect(await one.startAgain(args)).toBe(0);
    one.app.evaluate(({ app }) => { app.exit(0); }).catch(() => {});
    await expectQuit(one.exited);

    const two = await launchApp({ again: one.dir, state: { tunnel: 'works' }, args: ['--updated'], show: false });
    await expect.poll(() => connected(two.page), { timeout: 10000 }).toBe(true);
  });

  // The installer does not start (spawn refused, shell fallback fails):
  // before, the app disconnected the VPN and nothing happened. Now the card
  // says why and the app keeps running.
  // A click on the "Update verfügbar" toast installs it. Before, the toast
  // only went away and installing needed the tray menu.
  test('scheduled check → click on the update toast starts the verified installer and quits', async ({ launchApp, mock, offerUpdate }) => {
    const offer = offerUpdate('valid');
    const { page, exited, events, runScheduledUpdateCheck, clickToast } = await launchApp();
    await setupWithApiKey(page, mock);

    await runScheduledUpdateCheck();
    await expect(updateBanner(page)).toBeVisible();
    expect(await clickToast(escapeRegExp(OFFERED_VERSION))).toBe(true);
    await expectQuit(exited);
    expectInstallerLaunched(events(), offer);
  });

  // No verified file (gone, or not downloaded yet): the click fetches the
  // update first and then installs, instead of "kein geprüftes Update bereit".
  test('toast click without a verified installer downloads it again, then installs', async ({ launchApp, mock, offerUpdate }) => {
    const offer = offerUpdate('valid');
    const { page, exited, events, runScheduledUpdateCheck, clickToast, dropDownloadedUpdate } = await launchApp();
    await setupWithApiKey(page, mock);

    await runScheduledUpdateCheck();
    await expect(updateBanner(page)).toBeVisible();
    expect(mock.count(DOWNLOAD(offer))).toBe(1);
    expect(await dropDownloadedUpdate()).toBe(true);

    expect(await clickToast(escapeRegExp(OFFERED_VERSION))).toBe(true);
    await expectQuit(exited);
    expect(mock.count(DOWNLOAD(offer))).toBe(2);
    expectInstallerLaunched(events(), offer);
  });

  // Regression (log 1.43.1): two checks at once started two downloads into
  // the same file; the second overwrote the verified installer, the install
  // was rejected ("nach dem Download verändert"), then ENOENT on rename.
  test('two update checks at once download once and the install works', async ({ launchApp, mock, offerUpdate }) => {
    const offer = offerUpdate('valid');
    const { app, page, exited, events } = await launchApp();
    await setupWithApiKey(page, mock);

    await app.evaluate(() => Promise.all([globalThis.__gcE2E.updater._check(), globalThis.__gcE2E.updater.check()]));
    expect(mock.count(DOWNLOAD(offer))).toBe(1);
    await expect(updateBanner(page)).toBeVisible();

    await updateInstallButton(page).click();
    await expectQuit(exited);
    expectInstallerLaunched(events(), offer);
  });

  test('installer does not start: the card shows why, the app keeps running', async ({ launchApp, mock, offerUpdate }) => {
    offerUpdate('valid');
    const { app, page, events, runScheduledUpdateCheck } = await launchApp();
    await setupWithApiKey(page, mock);
    await runScheduledUpdateCheck();
    await expect(updateBanner(page)).toBeVisible();

    await app.evaluate(() => { globalThis.__gcE2E.installerLaunch = 'fail'; });
    await updateInstallButton(page).click();
    await expect(page.locator('#update-banner p.update-error')).toContainText(/nicht installiert werden|could not be installed/);
    await expect(updateInstallButton(page)).toBeEnabled();
    // Two starts of the same file: the first while the app holds the checked file open, then once more without holding it
    // (core updater launchInstaller). After that the shell, once.
    const spawns = events().filter((e) => e.type === 'installer.spawn');
    expect(spawns).toHaveLength(2);
    expect(spawns[1].sha256).toBe(spawns[0].sha256);
    expect(events().filter((e) => e.type === 'shell.openPath')).toHaveLength(1);
    await page.waitForTimeout(2500);
    expect(events().some((e) => e.type === 'app.before-quit')).toBe(false);
    expect(app.process().exitCode).toBeNull();
  });

  for (const mode of ['tampered-manifest', 'wrong-key', 'bad-download']) {
    test(`rejects an update with ${mode}: no banner, no install`, async ({ launchApp, mock, offerUpdate }) => {
      const offer = offerUpdate(mode);
      const { app, page, events, runScheduledUpdateCheck, trayLabels } = await launchApp();
      await setupWithApiKey(page, mock);

      await runScheduledUpdateCheck();
      expect(mock.count('/api/v1/client/update/check')).toBeGreaterThanOrEqual(1);
      // Signature/manifest problems are rejected before any download.
      expect(mock.count(DOWNLOAD(offer))).toBe(mode === 'bad-download' ? 1 : 0);

      await checkForUpdatesManually(page);
      await expect(page.locator('#update-check-result')).not.toBeEmpty();
      await expect(page.locator('#update-check-result')).not.toContainText(VERSION_RE);
      await expect(updateBanner(page)).toHaveCount(0);
      expect((await trayLabels()).some((l) => VERSION_RE.test(l))).toBe(false);

      // Even a direct install request (as from a stale banner) does nothing
      // and says so.
      expect(await page.evaluate(() => window.gatecontrol.update.install())).toMatchObject({ ok: false, code: 'not_ready' });
      await page.waitForTimeout(2000);
      expect(events().filter((e) => e.type === 'shell.openPath' || e.type === 'installer.spawn')).toHaveLength(0);
      expect(events().some((e) => e.type === 'app.before-quit')).toBe(false);
      expect(app.process().exitCode).toBeNull();
    });
  }
});
