'use strict';

// Connecting and disconnecting in the window (the tunnel is a fake, support/app-hooks.js).

const { test, expect } = require('./support/fixtures');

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
