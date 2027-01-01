'use strict';

// Connecting and disconnecting in the window (the tunnel is a fake, support/app-hooks.js).

const { test, expect } = require('./support/fixtures');
const { setupWithApiKey } = require('./support/ui');

test('disconnected while connecting: no error, no notification of one', async ({ launchApp }) => {
  const { app, page } = await launchApp();
  const states = () => page.evaluate(() => globalThis.seen.join(' '));
  const toasts = () => app.evaluate(() => JSON.stringify(globalThis.__gcE2E.toasts || []));
  await page.evaluate(() => { globalThis.seen = []; window.gatecontrol.tunnel.onState((s) => { if (s.status !== globalThis.seen.at(-1)) globalThis.seen.push(s.status); }); });
  await app.evaluate(() => { globalThis.__gcE2E.wgWaits = true; });
  await page.evaluate(() => { window.gatecontrol.tunnel.connect(); });
  await expect.poll(() => app.evaluate(() => globalThis.__gcE2E.events.some((e) => e.type === 'wg.connect'))).toBe(true);
  await page.evaluate(() => window.gatecontrol.tunnel.disconnect());
  await expect.poll(states).toBe('connecting disconnected');
  expect(await toasts()).not.toMatch(/aborted/);

  // one that fails still says so
  await app.evaluate(() => { globalThis.__gcE2E.wgWaits = false; });
  await page.evaluate(() => { window.gatecontrol.tunnel.connect(); });
  await expect.poll(states).toBe('connecting disconnected connecting error');
  await expect.poll(toasts).toMatch(/stubbed/);
});

const count = (events, type) => events().filter((e) => e.type === type).length;
const set = (app, values) => app.evaluate((_e, v) => { Object.assign(globalThis.__gcE2E, v); }, values);
const toasts = (app) => app.evaluate(() => JSON.stringify(globalThis.__gcE2E.toasts || []));
const status = (page) => page.evaluate(() => window.gatecontrol.tunnel.getStatus());
const start = (page) => page.evaluate(() => { window.gatecontrol.tunnel.connect(); });
const stop = (page) => page.evaluate(() => window.gatecontrol.tunnel.disconnect());

/** The app with a server, no connect under way, the kill switch as given; notifications so far are forgotten. */
async function ready(launchApp, mock, { killSwitch = false } = {}) {
  const { app, page, events } = await launchApp();
  await setupWithApiKey(page, mock);
  await stop(page);
  await set(app, { tunnel: 'works' });
  if (killSwitch) await page.evaluate(() => window.gatecontrol.killSwitch.toggle(true));
  await app.evaluate(() => { globalThis.__gcE2E.toasts.length = 0; });
  return { app, page, events };
}

test.describe('connect and disconnect', () => {
  test('disconnect while the configuration is fetched: the tunnel is not started', async ({ launchApp, mock }) => {
    const { app, page, events } = await ready(launchApp, mock);
    const held = mock.holdConfig();
    const before = count(events, 'wg.connect');
    await start(page);
    await held.arrived;
    await stop(page);
    held.release();
    await page.waitForTimeout(1000);
    expect(count(events, 'wg.connect')).toBe(before);
    expect((await status(page)).connected).toBe(false);
    expect(await toasts(app)).not.toMatch(/Verbindungsfehler|Connection error|abgebrochen/i);
  });

  test('disconnect while the kill switch is turned on: no tunnel, nothing blocks', async ({ launchApp, mock }) => {
    const { app, page, events } = await ready(launchApp, mock, { killSwitch: true });
    await set(app, { killSwitchSlow: 800 });
    const [tunnels, rules] = [count(events, 'wg.connect'), count(events, 'killswitch.enable')];
    await start(page);
    await expect.poll(() => count(events, 'killswitch.enable')).toBe(rules + 1);
    await stop(page);
    await page.waitForTimeout(1500);
    expect(count(events, 'wg.connect')).toBe(tunnels);
    expect((await status(page)).connected).toBe(false);
  });

  test('connected with the kill switch on means it blocks; otherwise an error and no tunnel', async ({ launchApp, mock }) => {
    const { app, page } = await ready(launchApp, mock, { killSwitch: true });
    await start(page);
    await expect.poll(async () => (await status(page)).connected).toBe(true);
    expect((await status(page)).blocking).toBe(true);
    await stop(page);
    expect(await status(page)).toMatchObject({ connected: false, blocking: false });
    await set(app, { killSwitchOpen: true });
    await start(page);
    await expect.poll(() => toasts(app)).toMatch(/Kill-Switch ließ sich nicht einschalten|kill switch could not be turned on/i);
    expect((await status(page)).connected).toBe(false);
  });

  test('the server disables the device while the connection is being restored: it stays disconnected', async ({ launchApp, mock }) => {
    const { app, page, events } = await ready(launchApp, mock);
    await start(page);
    await expect.poll(async () => (await status(page)).connected).toBe(true);
    // connected is complete when the monitor runs
    await expect.poll(() => app.evaluate(() => globalThis.__gcE2E.monitor.running)).toBe(true);
    const tunnels = count(events, 'wg.connect');
    await app.evaluate(() => { const m = globalThis.__gcE2E.monitor; m.stop(); m.onDisconnect(); });
    await expect.poll(async () => (await status(page)).connected).toBe(false);
    expect(await app.evaluate(() => globalThis.__gcE2E.monitor.peerDisabled({ enabled: false }))).toBe(true);
    await expect.poll(() => toasts(app)).toMatch(/deaktiviert|disabled/i);
    await page.waitForTimeout(4000); // the first attempt would come after 2 s
    expect(count(events, 'wg.connect')).toBe(tunnels);
    expect((await status(page)).connected).toBe(false);
  });

  test('turned off while a connect is under way, the kill switch stays off', async ({ launchApp, mock }) => {
    const { app, page } = await ready(launchApp, mock, { killSwitch: true });
    await set(app, { killSwitchSlow: 800 });
    await start(page);
    await page.waitForTimeout(300);
    await page.evaluate(() => window.gatecontrol.killSwitch.toggle(false));
    await expect.poll(async () => (await status(page)).connected).toBe(true);
    await page.waitForTimeout(1200);
    expect(await status(page)).toMatchObject({ connected: true, killSwitch: false, blocking: false });
  });
});
