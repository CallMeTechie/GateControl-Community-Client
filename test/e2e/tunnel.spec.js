'use strict';

// Connecting and disconnecting in the window (the tunnel is a fake, support/app-hooks.js).

const fs = require('node:fs');
const path = require('node:path');
const { test, expect } = require('./support/fixtures');
const { setupWithApiKey } = require('./support/ui');

test('disconnected while connecting: no error, no notification of one', async ({ launchApp, mock }) => {
  const { app, page } = await ready(launchApp, mock);
  await set(app, { tunnel: null });
  const states = () => page.evaluate(() => globalThis.seen.join(' '));
  const toasts = () => app.evaluate(() => JSON.stringify(globalThis.__gcE2E.toasts || []));
  await page.evaluate(() => { globalThis.seen = []; window.gatecontrol.tunnel.onState((s) => { if (s.status !== globalThis.seen.at(-1)) globalThis.seen.push(s.status); }); });
  await app.evaluate(() => { globalThis.__gcE2E.wgWaits = true; });
  await page.evaluate(() => { window.gatecontrol.tunnel.connect(); });
  await expect.poll(states).toBe('connecting');
  await expect.poll(() => app.evaluate(() => globalThis.__gcE2E.events.at(-1).type)).toBe('wg.connect');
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
  const env = await launchApp();
  const { app, page } = env;
  await setupWithApiKey(page, mock);
  await stop(page);
  await set(app, { tunnel: 'works' });
  if (killSwitch) await page.evaluate(() => window.gatecontrol.killSwitch.toggle(true));
  await app.evaluate(() => { globalThis.__gcE2E.toasts.length = 0; });
  return { ...env };
}

const SETTLED = 800; // the button means something else since a moment (renderer.js SETTLE_MS)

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

  test('disconnect while the other end has not answered yet: no error, also not later', async ({ launchApp, mock }) => {
    const { app, page, events } = await ready(launchApp, mock, { killSwitch: true });
    await set(app, { noHandshake: true });
    await page.evaluate(() => { globalThis.seen = []; window.gatecontrol.tunnel.onState((s) => globalThis.seen.push(s.status)); });
    const [tunnels, asked] = [count(events, 'wg.connect'), count(events, 'wg.stats')];
    await start(page);
    await expect.poll(() => count(events, 'wg.connect')).toBe(tunnels + 1);
    await expect.poll(() => count(events, 'wg.stats')).toBeGreaterThan(asked + 1);
    await stop(page);
    await page.waitForTimeout(11000); // the check itself gives up after 10 s
    expect(await page.evaluate(() => globalThis.seen)).not.toContain('error');
    expect(await toasts(app)).not.toMatch(/Verbindungsfehler|Connection error|Handshake/i);
    expect(await status(page)).toMatchObject({ connected: false, blocking: false });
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

  /** Connected, and disconnecting takes a while. */
  async function up(launchApp, mock, o) {
    const env = await ready(launchApp, mock, o);
    await start(env.page);
    await expect.poll(async () => (await status(env.page)).connected).toBe(true);
    await expect.poll(() => env.app.evaluate(() => globalThis.__gcE2E.monitor.running)).toBe(true);
    await set(env.app, { wgSlowOff: 1500 });
    env.tunnels = () => count(env.events, 'wg.connect');
    env.offs = count(env.events, 'wg.disconnect');
    env.disconnecting = () => expect.poll(() => count(env.events, 'wg.disconnect')).toBe(env.offs + 1);
    return env;
  }

  test('a new policy while somebody disconnects does not connect again', async ({ launchApp, mock }) => {
    mock.setPush({ topics: [], items: [] });
    const { app, page, tunnels, disconnecting } = await up(launchApp, mock);
    await set(app, { wgSlowOff: 5000 });
    await page.evaluate(() => window.gatecontrol.config.set('tunnel.splitTunnel', true));
    expect(await page.evaluate(() => window.gatecontrol.config.get('tunnel.splitTunnel'))).toBe(true);
    await expect.poll(() => mock.pushStreams()).toBeGreaterThan(0);
    const before = tunnels();
    const off = page.evaluate(() => window.gatecontrol.tunnel.disconnect());
    await disconnecting();
    const asked = mock.count('/api/v1/client/policy');
    mock.setPolicy({ killSwitch: 'user', autoConnect: 'user', autostart: 'user', splitTunnelModes: ['off'], splitTunnelLocked: true, lockSettings: false, lockServer: false }, 'e2e0000000000002');
    mock.pushControl({ type: 'policy_changed', policy_version: 'e2e0000000000002' });
    await expect.poll(() => mock.count('/api/v1/client/policy')).toBeGreaterThan(asked);
    await expect.poll(() => page.evaluate(() => window.gatecontrol.config.get('tunnel.splitTunnel'))).toBe(false);
    expect((await status(page)).connected, 'still disconnecting').toBe(true);
    await set(app, { wgSlowOff: 0 }); // a second disconnect, of a restart, would be quick
    await off;
    await page.waitForTimeout(2500);
    expect(tunnels()).toBe(before);
    expect((await status(page)).connected).toBe(false);
  });

  test('reconnecting: a disconnect or a disabled device meanwhile wins', async ({ launchApp, mock }) => {
    const { app, page, tunnels, disconnecting } = await up(launchApp, mock);
    const before = tunnels();
    page.evaluate(() => window.gatecontrol.tunnel.reconnect()).catch(() => {});
    await disconnecting();
    expect(await app.evaluate(() => globalThis.__gcE2E.monitor.peerDisabled({ enabled: false }))).toBe(true);
    await page.waitForTimeout(4500);
    expect(tunnels()).toBe(before);
    expect((await status(page)).connected).toBe(false);
  });

  for (const what of ['the device is disabled', 'there is a new configuration']) {
    test(`restoring without an answer, ${what}: the app finds out`, async ({ launchApp, mock }) => {
      test.setTimeout(90000);
      const { app, page, tunnels } = await up(launchApp, mock, { killSwitch: true });
      const config = what === 'the device is disabled' ? null : mock.newConfig();
      if (!config) mock.setPeerEnabled(false);
      await set(app, config ? { answersTo: '10.8.0.7/32' } : { noHandshake: true });
      const before = tunnels();
      await app.evaluate(() => { const m = globalThis.__gcE2E.monitor; m.stop(); m.onDisconnect(); });
      await expect.poll(tunnels, { timeout: 15000 }).toBe(before + 1);
      expect((await status(page)).status).toBe('reconnecting');
      await app.evaluate(({ powerMonitor }) => { powerMonitor.emit('resume'); }); // does not wait for the half minute
      if (config) await expect.poll(() => status(page), { timeout: 30000 }).toMatchObject({ connected: true, blocking: true });
      else {
        await expect.poll(async () => (await status(page)).status, { timeout: 30000 }).toBe('disconnected');
        await expect.poll(() => status(page)).toMatchObject({ connected: false, blocking: false });
        await expect.poll(() => toasts(app)).toMatch(/deaktiviert|gesperrt|disabled|blocked/i);
      }
    });
  }

  test('blocked when Windows shut down: opening the app lifts it without „connect automatically“, else it goes on blocking', async ({ launchApp, mock }) => {
    const one = await up(launchApp, mock, { killSwitch: true });
    for (const auto of [false, true]) {
      const last = auto ? await launchApp({ again: one.dir, state: { tunnel: 'works' } }) : one;
      await last.page.evaluate((on) => window.gatecontrol.config.set('tunnel.autoConnect', on), auto);
      await last.app.close();
      const seen = one.events().length;
      const next = await launchApp({ again: one.dir, state: { tunnel: 'works', leftBlocked: true } });
      const since = () => one.events().slice(seen).map((e) => e.type).filter((t) => /^(killswitch|wg\.connect)/.test(t));
      await expect.poll(() => status(next.page), { timeout: 15000 }).toMatchObject({ connected: auto, blocking: auto });
      expect(since()[0]).toBe(auto ? 'killswitch.enable' : 'killswitch.recover');
      if (auto) expect(since()).not.toContain('killswitch.recover'); else expect(since()).not.toContain('wg.connect');
      await next.app.close();
    }
  });

  test('the kill switch without „start with Windows“: it says what happens after a shutdown', async ({ launchApp, mock }) => {
    const { app, page } = await up(launchApp, mock);
    const turn = (on) => page.evaluate((v) => window.gatecontrol.killSwitch.toggle(v), on);
    await turn(true);
    expect(await toasts(app)).not.toMatch(/herunter|shut down/);
    await turn(false);
    await page.evaluate(() => window.gatecontrol.config.set('app.startWithWindows', false));
    await turn(true);
    await expect.poll(() => toasts(app)).toMatch(/herunter|shut down/);
  });

  test('set up at a server again while connected: the tunnel is built anew', async ({ launchApp, mock }) => {
    const { app, page, tunnels } = await up(launchApp, mock);
    await set(app, { wgSlowOff: 0 });
    const before = tunnels();
    await page.evaluate((o) => window.gatecontrol.server.setup(o), { url: mock.url, apiKey: mock.token });
    await expect.poll(tunnels).toBe(before + 1);
    await expect.poll(async () => (await status(page)).connected).toBe(true);
  });

  test('another server that does not answer: everything stays with the one before', async ({ launchApp, mock }) => {
    const { page, events } = await ready(launchApp, mock);
    const before = count(events, 'wg.connect');
    const r = await page.evaluate(() => window.gatecontrol.server.setup({ url: 'https://127.0.0.1:9', apiKey: 'gc_x' }));
    expect(r.success).toBe(false);
    await start(page);
    await expect.poll(async () => (await status(page)).connected).toBe(true);
    expect(count(events, 'wg.connect')).toBe(before + 1);
    expect((await status(page)).endpoint).toBe(mock.url);
  });

  test('set up, and the server gives no configuration yet: a sentence, no tunnel', async ({ launchApp, mock }) => {
    const { app, page, events } = await launchApp();
    await set(app, { tunnel: 'works' });
    const held = mock.holdConfig();
    await setupWithApiKey(page, mock);
    await start(page);
    await held.arrived;
    held.release();
    await expect.poll(() => toasts(app)).toMatch(/noch kein VPN eingerichtet|no VPN is set up/i);
    expect(count(events, 'wg.connect')).toBe(0);
    expect((await status(page)).connected).toBe(false);
  });

  test('the kill switch cannot be turned on while connecting: a sentence, not what the firewall says', async ({ launchApp, mock }) => {
    for (const [refused, says] of [['open', /Es wird nichts gesperrt|nothing is blocked/i], ['blocking', /sperrt aber schon|blocks already|already block/i]]) {
      const { app, page } = await ready(launchApp, mock, { killSwitch: true });
      await set(app, { killSwitchRefused: refused });
      await start(page);
      await expect.poll(() => toasts(app)).toMatch(says);
      expect(await toasts(app)).not.toMatch(/E2E/);
      expect(await status(page)).toMatchObject({ connected: false, blocking: refused === 'blocking' });
      await app.close();
    }
  });

  test('no answer from the other end says so in words', async ({ launchApp, mock }) => {
    const { app, page } = await ready(launchApp, mock);
    await set(app, { noHandshake: true });
    await start(page);
    await expect.poll(() => toasts(app), { timeout: 20000 }).toMatch(/Der VPN-Server antwortet nicht|The VPN server does not answer/i);
  });

  test('no answer, and only the old address of the server is known: what helps is said', async ({ launchApp, mock }) => {
    const { app, page } = await ready(launchApp, mock, { killSwitch: true });
    await set(app, { noHandshake: true, onlyOldAddress: true });
    await start(page);
    await expect.poll(() => toasts(app), { timeout: 20000 }).toMatch(/(nur seine bisherige Adresse|only knows its previous address).*(Anmeldeseite|sign-in page)/i);
    await app.evaluate(() => { globalThis.__gcE2E.toasts.length = 0; });
    mock.setPolicy({ killSwitch: 'required', autoConnect: 'user', autostart: 'user', lockSettings: false, lockServer: false }, 'e2e0000000000031');
    await page.evaluate(() => window.gatecontrol.policy.refresh());
    await start(page);
    await expect.poll(() => toasts(app), { timeout: 20000 }).toMatch(/Administrator um Hilfe|ask your administrator/i);
    expect(await toasts(app)).not.toMatch(/abzubrechen|cancel/i);
  });

  test('the kill switch is switched while connecting: the window goes on saying that it connects', async ({ launchApp, mock }) => {
    const { app, page, events } = await ready(launchApp, mock);
    await set(app, { wgWaits: true });
    const before = count(events, 'wg.connect');
    await start(page);
    await expect.poll(() => count(events, 'wg.connect')).toBe(before + 1);
    await page.evaluate(() => { globalThis.seen = []; window.gatecontrol.tunnel.onState((s) => globalThis.seen.push(s.status)); });
    await page.evaluate(() => window.gatecontrol.killSwitch.toggle(true));
    await expect.poll(() => page.evaluate(() => globalThis.seen.length)).toBeGreaterThan(0);
    expect(await page.evaluate(() => globalThis.seen)).toEqual(['connecting']);
    await stop(page);
  });

  for (const state of ['connecting', 'reconnecting']) {
    for (const where of ['#connect-btn', '#side-conn-toggle', 'tray']) {
      test(`cancel while ${state} (${where}): off at once, nothing blocks, no more attempts`, async ({ launchApp, mock }) => {
        const { app, page, events, clickTrayItem } = state === 'connecting' ? await ready(launchApp, mock, { killSwitch: true }) : await up(launchApp, mock, { killSwitch: true });
        await page.locator('.nav-btn[data-page="status"]').click();
        await set(app, { noHandshake: true, tunnel: state === 'connecting' ? 'works' : null });
        if (state === 'connecting') await page.locator('#connect-btn').click();
        else await app.evaluate(() => { const m = globalThis.__gcE2E.monitor; m.stop(); m.onDisconnect(); });
        await expect(page.locator('#connect-btn')).toHaveText(/Abbrechen|Cancel/);
        await expect.poll(async () => (await status(page)).blocking).toBe(true);
        await expect(page.locator('#sb-ks')).not.toHaveText(/gerade nicht|not blocking/);
        if (where === 'tray') expect(await clickTrayItem('^(Abbrechen|Cancel)$')).toBe(true);
        else { await page.waitForTimeout(SETTLED); await page.locator(where).click(); }
        await expect(page.locator('#connect-btn')).toHaveText(/Verbinden|Connect/, { timeout: 3000 });
        await expect.poll(async () => { const s = await status(page); return [s.connected, s.blocking]; }).toEqual([false, false]);
        const attempts = count(events, 'wg.connect');
        await page.waitForTimeout(3000);
        expect(count(events, 'wg.connect')).toBe(attempts);
        expect(await toasts(app)).not.toMatch(/Verbindungsfehler|Connection error/i);
      });
    }
  }

  for (const where of ['#connect-btn', '#side-conn-toggle']) {
    test(`a double click connects or disconnects, and does not take it back (${where}); the keyboard cancels at once`, async ({ launchApp, mock }) => {
      const { app, page, events } = await ready(launchApp, mock);
      await page.locator('.nav-btn[data-page="status"]').click();
      await set(app, { noHandshake: true });
      const button = page.locator(where);
      const cancelled = () => count(events, 'wg.disconnect');
      const twice = [() => button.dblclick(), async () => { // slowly, and without Playwright waiting until the button stands still
        const { x, y, width, height } = await button.boundingBox();
        await page.mouse.click(x + width / 2, y + height / 2);
        await page.waitForTimeout(300);
        await page.mouse.click(x + 20, y + height / 2);
      }];
      for (const click of twice) {
        await page.waitForTimeout(SETTLED);
        const before = cancelled();
        await click();
        await page.waitForTimeout(1000);
        expect(cancelled()).toBe(before);
        await expect(page.locator('#connect-btn')).toHaveText(/Abbrechen|Cancel/);
        await button.click(); // now it is meant
        await expect(page.locator('#connect-btn')).toHaveText(/Verbinden|Connect/, { timeout: 3000 });
      }
      await page.waitForTimeout(SETTLED);
      await button.click();
      await expect(page.locator('#connect-btn')).toHaveText(/Abbrechen|Cancel/);
      await button.press('Enter');
      await expect(page.locator('#connect-btn')).toHaveText(/Verbinden|Connect/, { timeout: 3000 });

      await set(app, { noHandshake: false });
      for (const click of twice) {
        await page.waitForTimeout(SETTLED);
        await button.click();
        await expect.poll(async () => (await status(page)).connected).toBe(true);
        await page.waitForTimeout(SETTLED);
        await click();
        await page.waitForTimeout(1500);
        expect((await status(page)).connected).toBe(false);
        await expect(page.locator('#connect-btn')).toHaveText(/Verbinden|Connect/);
      }
    });
  }

  for (const where of ['#hero-cancel-btn', 'tray']) {
    test(`connecting by hand has failed and it goes on blocking: cancel lifts that (${where})`, async ({ launchApp, mock }) => {
      const { app, page, clickTrayItem, trayLabels } = await ready(launchApp, mock, { killSwitch: true });
      await page.locator('.nav-btn[data-page="status"]').click();
      await expect(page.locator('#hero-cancel-btn')).toBeHidden();
      await set(app, { tunnel: null });
      await page.locator('#connect-btn').click();
      await expect(page.locator('#hero-cancel-btn')).toBeVisible();
      await expect(page.locator('#hero-sub')).toHaveText(/blockiert|blocked/);
      expect((await status(page)).blocking).toBe(true);
      if (where === 'tray') expect(await clickTrayItem('^(Abbrechen|Cancel)$')).toBe(true);
      else await page.locator(where).click();
      await expect.poll(async () => (await status(page)).blocking).toBe(false);
      await expect(page.locator('#hero-cancel-btn')).toBeHidden();
      expect((await trayLabels()).filter((l) => /^(Abbrechen|Cancel)$/.test(l))).toEqual([]);
    });
  }

  test('cancel where the policy prescribes the kill switch: off, and it goes on blocking; always on: no cancel', async ({ launchApp, mock }) => {
    const { app, page, clickTrayItem } = await ready(launchApp, mock);
    await page.locator('.nav-btn[data-page="status"]').click();
    const policy = (more) => mock.setPolicy({ killSwitch: 'required', autoConnect: 'user', autostart: 'user', lockSettings: false, lockServer: false, ...more }, `e2e00000000000${Object.keys(more).length + 20}`);
    policy({});
    await page.evaluate(() => window.gatecontrol.policy.refresh());
    await set(app, { noHandshake: true });
    await page.locator('#connect-btn').click();
    await expect.poll(async () => (await status(page)).blocking).toBe(true);
    await page.waitForTimeout(SETTLED);
    await page.locator('#connect-btn').click();
    await expect(page.locator('#connect-btn')).toHaveText(/Verbinden|Connect/, { timeout: 3000 });
    await page.waitForTimeout(1000);
    expect(await status(page)).toMatchObject({ connected: false, blocking: true });

    policy({ autoConnect: 'always_on' });
    await page.evaluate(() => window.gatecontrol.policy.refresh());
    await expect(page.locator('#connect-btn')).toHaveText(/Abbrechen|Cancel/, { timeout: 10000 });
    await expect(page.locator('#connect-btn')).toBeDisabled();
    await expect(page.locator('#side-conn-toggle')).toBeDisabled();
    expect(await clickTrayItem('^(Verbinden|Connect)$')).toBe(false);
  });

  test('a restart of the tunnel: the kill switch blocks all the time', async ({ launchApp, mock }) => {
    const { page, events } = await up(launchApp, mock, { killSwitch: true });
    for (const change of ['the same', 'a new configuration']) {
      if (change !== 'the same') mock.newConfig();
      const seen = events().length;
      await page.evaluate(() => window.gatecontrol.tunnel.reconnect());
      await expect.poll(() => status(page), { timeout: 15000 }).toMatchObject({ connected: true, blocking: true });
      const since = events().slice(seen).map((e) => e.type).filter((t) => /^(killswitch|wg\.(dis)?connect)/.test(t));
      expect(since, change).not.toContain('killswitch.disable');
      expect(since.indexOf('killswitch.enable'), 'let through before the change').toBeLessThan(since.indexOf('wg.disconnect'));
    }
  });

  test('a restart that fails goes on quietly; the kill switch blocks', async ({ launchApp, mock }) => {
    const { app, page } = await up(launchApp, mock, { killSwitch: true });
    await app.evaluate(() => { globalThis.__gcE2E.toasts.length = 0; });
    await set(app, { tunnel: null });
    page.evaluate(() => window.gatecontrol.tunnel.reconnect()).catch(() => {});
    await expect.poll(() => status(page)).toMatchObject({ connected: false, blocking: true });
    await page.waitForTimeout(1500);
    await expect(page.locator('#connect-btn')).toHaveText(/Abbrechen|Cancel/);
    expect(await toasts(app)).not.toMatch(/Verbindungsfehler|Connection error/i);
    await set(app, { tunnel: 'works' });
    await expect.poll(async () => (await status(page)).connected, { timeout: 15000 }).toBe(true);
  });

  test('„connect automatically“ turned off while it tries at the start: it stops, nothing blocks', async ({ launchApp, mock }) => {
    const one = await ready(launchApp, mock, { killSwitch: true });
    await one.app.close();
    const { page, events } = await launchApp({ again: one.dir, state: { tunnel: null } });
    await expect.poll(async () => (await status(page)).blocking, { timeout: 15000 }).toBe(true);
    await page.evaluate(() => window.gatecontrol.config.set('tunnel.autoConnect', false));
    await expect.poll(async () => { const s = await status(page); return [s.connected, s.blocking]; }).toEqual([false, false]);
    await expect(page.locator('#connect-btn')).toHaveText(/Verbinden|Connect/);
    const attempts = count(events, 'wg.connect');
    await page.waitForTimeout(6500);
    expect(count(events, 'wg.connect')).toBe(attempts);
  });

  test('at the start it blocks at once, before the server is asked; what is new there comes after connecting', async ({ launchApp, mock }) => {
    const one = await up(launchApp, mock, { killSwitch: true }); // a configuration is on the PC
    await one.app.close();
    const config = mock.newConfig();
    const seen = one.events().length;
    const onThePc = () => fs.readFileSync(path.join(one.dir, 'userData', 'wireguard', 'gatecontrol0.conf'), 'utf8');
    expect(onThePc()).not.toBe(config);
    const { page, events } = await launchApp({ again: one.dir, state: { tunnel: 'works', serverBehindBlock: true } });
    await expect.poll(onThePc, { timeout: 20000 }).toBe(config);
    const since = events().slice(seen).map((e) => e.type).filter((t) => /^(killswitch|wg\.connect|api)/.test(t));
    expect(since.slice(0, 4)).toEqual(['killswitch.enable', 'api.blocked', 'killswitch.enable', 'wg.connect']);
    await expect.poll(() => status(page), { timeout: 15000 }).toMatchObject({ connected: true, blocking: true });
  });

  for (const answer of ['free', 'kept']) test(`the start fails after the block: the person decides (${answer}); the next one shows the window first, the one after is as ever`, async ({ launchApp, mock }) => {
    test.setTimeout(120000);
    const one = await up(launchApp, mock, { killSwitch: true });
    await one.app.close();
    const run = async (o, n = one.events().length) => ({ ...await launchApp({ again: one.dir, ...o }), since: () => one.events().slice(n).map((e) => e.type).filter((t) => /^(killswitch|wg\.connect|dialog|app)/.test(t)) });

    const broken = await run({ state: { tunnel: 'works', startFails: true, ...(answer === 'free' ? { askAnswer: 0 } : {}) }, window: false });
    expect(await broken.exited).toBe(1);
    expect(broken.since()).toEqual(['killswitch.enable', 'dialog.ask', ...(answer === 'free' ? ['killswitch.recover', 'killswitch.disable'] : [])]);
    expect(one.events().findLast((e) => e.type === 'dialog.ask')).toMatchObject({ blocking: true, detail: expect.stringMatching(/bleibt das Internet gesperrt|The internet stays blocked/) });

    const next = await run({ state: { tunnel: 'works' } });
    await expect.poll(() => status(next.page), { timeout: 20000 }).toMatchObject({ connected: true, blocking: true });
    // kept: nothing opens in between. Freed: it blocks again once the VPN stands
    expect(next.since()[0]).toBe(answer === 'free' ? 'killswitch.recover' : 'killswitch.enable');
    expect(next.since().indexOf('killswitch.disable')).toBe(-1);
    if (answer === 'kept') expect(await toasts(next.app)).toMatch(/erst jetzt|only blocks now/);
    else expect(next.since().indexOf('killswitch.enable')).toBeGreaterThan(next.since().indexOf('wg.connect'));
    await next.app.close();

    const last = await run({ state: { tunnel: 'works' } });
    await expect.poll(() => status(last.page), { timeout: 20000 }).toMatchObject({ connected: true, blocking: true });
    expect(last.since()[0]).toBe('killswitch.enable');
    expect(await toasts(last.app)).not.toMatch(/erst jetzt|only blocks now/);
  });

  test('the start fails and the policy prescribes the kill switch: it stays blocked unless the person unblocks it', async ({ launchApp, mock }) => {
    const one = await up(launchApp, mock);
    mock.setPolicy({ killSwitch: 'required', autoConnect: 'user', autostart: 'user', lockSettings: false, lockServer: false }, 'e2e0000000000061');
    await one.page.evaluate(() => window.gatecontrol.policy.refresh());
    await one.app.close();
    for (let n = 0; n < 2; n++) { // the second time as well: it does not open to show the window first
      const seen = one.events().length;
      const broken = await launchApp({ again: one.dir, state: { startFails: true }, window: false });
      expect(await broken.exited).toBe(1);
      expect(one.events().slice(seen).map((e) => e.type).filter((t) => /^(killswitch|dialog)/.test(t))).toEqual(['killswitch.enable', 'dialog.ask']);
    }
    const seen = one.events().length;
    const freed = await launchApp({ again: one.dir, state: { startFails: true, askAnswer: 0 }, window: false });
    expect(await freed.exited).toBe(1);
    expect(one.events().slice(seen).map((e) => e.type).filter((t) => /^(killswitch|dialog)/.test(t))).toEqual(['killswitch.enable', 'dialog.ask', 'killswitch.recover', 'killswitch.disable']);
  });

  test('the services do not even start, and nothing says that it blocks: what is left is lifted, and it is said', async ({ launchApp, mock }) => {
    const one = await up(launchApp, mock, { killSwitch: true });
    await one.app.close();
    fs.rmSync(path.join(one.dir, 'userData', 'killswitch-state.json'), { force: true });
    const seen = one.events().length;
    const broken = await launchApp({ again: one.dir, state: { servicesFail: true }, window: false });
    expect(await broken.exited).toBe(1);
    expect(one.events().slice(seen).map((e) => e.type).filter((t) => /^(killswitch|dialog)/.test(t))).toEqual(['killswitch.recover', 'killswitch.disable', 'dialog.error']);
  });

  test('the services do not even start, and a crash has left it blocked: the person is asked', async ({ launchApp, mock }) => {
    const one = await up(launchApp, mock, { killSwitch: true });
    await one.app.close();
    fs.writeFileSync(path.join(one.dir, 'userData', 'killswitch-state.json'), JSON.stringify({ blocking: true, updatedAt: new Date().toISOString() }));
    for (const askAnswer of [1, 0]) {
      const seen = one.events().length;
      const broken = await launchApp({ again: one.dir, state: { servicesFail: true, askAnswer }, window: false });
      expect(await broken.exited).toBe(1);
      expect(one.events().slice(seen).map((e) => e.type).filter((t) => /^(killswitch|dialog)/.test(t))).toEqual(['dialog.ask', ...(askAnswer === 0 ? ['killswitch.recover', 'killswitch.disable'] : [])]);
    }
  });

  test('the start fails, unblocked, and the other app goes on blocking: that is said', async ({ launchApp, mock }) => {
    const one = await up(launchApp, mock, { killSwitch: true });
    await one.app.close();
    const seen = one.events().length;
    const broken = await launchApp({ again: one.dir, state: { startFails: true, askAnswer: 0, otherBlocks: true }, window: false });
    expect(await broken.exited).toBe(1);
    expect(one.events().slice(seen).filter((e) => /^dialog/.test(e.type))).toMatchObject([{ type: 'dialog.ask' }, { type: 'dialog.error', content: expect.stringMatching(/GateControl Pro (sperrt das Internet weiter|goes on blocking)/) }]);
  });

  test('the firewall does not answer at the start: the window comes all the same', async ({ launchApp, mock }) => {
    test.setTimeout(90000);
    const one = await up(launchApp, mock, { killSwitch: true });
    await one.app.close();
    const { page } = await launchApp({ again: one.dir, state: { tunnel: 'works', killSwitchSilent: true } });
    await expect(page.locator('#connect-btn')).toBeVisible({ timeout: 30000 });
    await expect(page.locator('#connect-btn')).toHaveText(/Abbrechen|Cancel/, { timeout: 10000 });
  });

  test('a key held down counts once', async ({ launchApp, mock }) => {
    const { app, page, events } = await ready(launchApp, mock);
    await page.locator('.nav-btn[data-page="status"]').click();
    await set(app, { noHandshake: true });
    for (const where of ['#connect-btn', '#side-conn-toggle']) {
      const before = count(events, 'wg.disconnect');
      await page.locator(where).focus();
      for (let i = 0; i < 8; i++) { await page.keyboard.down('Enter'); await page.waitForTimeout(60); }
      await page.keyboard.up('Enter');
      await expect(page.locator('#connect-btn')).toHaveText(/Abbrechen|Cancel/);
      expect(count(events, 'wg.disconnect')).toBe(before);
      await page.keyboard.press('Enter');
      await expect(page.locator('#connect-btn')).toHaveText(/Verbinden|Connect/, { timeout: 3000 });
    }
  });

  test('the configuration on the PC is out of date and the server is behind the block: cancel and connect brings the new one', async ({ launchApp, mock }) => {
    const one = await up(launchApp, mock, { killSwitch: true });
    await one.app.close();
    mock.newConfig();
    const { page } = await launchApp({ again: one.dir, state: { tunnel: 'works', serverBehindBlock: true, answersTo: '10.8.0.7/32' } });
    await expect(page.locator('#connect-btn')).toHaveText(/Abbrechen|Cancel/, { timeout: 15000 });
    await expect.poll(() => status(page)).toMatchObject({ connected: false, blocking: true, status: 'connecting' });
    await page.waitForTimeout(SETTLED);
    await page.locator('#connect-btn').click();
    await expect.poll(() => status(page)).toMatchObject({ connected: false, blocking: false, status: 'disconnected' });
    await page.waitForTimeout(SETTLED);
    await page.locator('#connect-btn').click();
    await expect.poll(() => status(page), { timeout: 15000 }).toMatchObject({ connected: true, blocking: true });
  });

  test('blocked without a VPN: cancel stays there whatever else changes, also with locked settings; never where the policy forbids it', async ({ launchApp, mock }) => {
    const { app, page, trayLabels } = await ready(launchApp, mock, { killSwitch: true });
    await page.locator('.nav-btn[data-page="status"]').click();
    const cancel = page.locator('#hero-cancel-btn');
    const inTray = async () => (await trayLabels()).some((l) => /^(Abbrechen|Cancel)$/.test(l));
    const policy = async (more, n) => {
      mock.setPolicy({ killSwitch: 'user', autoConnect: 'user', autostart: 'user', lockSettings: false, lockServer: false, ...more }, `e2e000000000004${n}`);
      await page.evaluate(() => window.gatecontrol.policy.refresh());
    };
    await expect(page.locator('#hero-sub')).not.toHaveText(/blockiert|blocked/); // wanted, but it does not block yet
    await set(app, { tunnel: null });
    await page.locator('#connect-btn').click();
    await expect(cancel).toBeVisible();
    for (const [more, n] of [[{ lockServer: true }, 1], [{ lockSettings: true }, 2]]) {
      await policy(more, n);
      await expect(page.locator('#hero-sub')).toHaveText(/blockiert|blocked/);
      await expect(cancel).toBeVisible();
      expect(await inTray()).toBe(true);
      expect((await trayLabels()).some((l) => /Internet gesperrt|internet blocked/.test(l))).toBe(true);
    }
    await policy({ killSwitch: 'required' }, 3);
    await expect(cancel).toBeHidden();
    expect(await inTray()).toBe(false);
  });

  test('„connect automatically“ turned off while it tries: a prescribed kill switch goes on blocking', async ({ launchApp, mock }) => {
    const one = await ready(launchApp, mock);
    mock.setPolicy({ killSwitch: 'required', autoConnect: 'user', autostart: 'user', lockSettings: false, lockServer: false }, 'e2e0000000000051');
    await one.page.evaluate(() => window.gatecontrol.policy.refresh());
    await one.app.close();
    const { page } = await launchApp({ again: one.dir, state: { tunnel: null } });
    await expect.poll(() => status(page), { timeout: 15000 }).toMatchObject({ blocking: true, status: 'connecting' });
    await page.evaluate(() => window.gatecontrol.config.set('tunnel.autoConnect', false));
    await expect.poll(() => status(page)).toMatchObject({ connected: false, blocking: true, status: 'disconnected' });
  });

  test('at the start without a network: quiet, it goes on by itself, and the kill switch blocks all the time', async ({ launchApp, mock }) => {
    test.setTimeout(120000);
    const one = await ready(launchApp, mock, { killSwitch: true });
    await one.app.close();
    const before = count(one.events, 'wg.connect');
    const { app, page, events } = await launchApp({ again: one.dir, state: { tunnel: 'works', noHandshake: true } });
    await expect.poll(() => count(events, 'wg.connect'), { timeout: 20000 }).toBe(before + 1);
    const seen = new Set();
    for (let i = 0; i < 90 && count(events, 'wg.connect') < before + 2; i++) { // through the first failure and the pause after it
      const s = await status(page);
      seen.add(`${s.connected} ${s.blocking}`);
      await page.waitForTimeout(500);
    }
    expect([...seen]).toEqual(['false true']);
    expect(count(events, 'wg.connect')).toBe(before + 2);
    expect(await toasts(app)).not.toMatch(/Verbindungsfehler|Connection error|antwortet nicht|does not answer/i);
    await expect(page.locator('body')).not.toContainText(/antwortet nicht|does not answer/i);
    await set(app, { noHandshake: false });
    await expect.poll(async () => (await status(page)).connected, { timeout: 15000 }).toBe(true);
  });

  test('quitting ends although the firewall does not answer', async ({ launchApp, mock }) => {
    test.setTimeout(90000);
    const { app, clickTrayItem, exited } = await up(launchApp, mock, { killSwitch: true });
    await set(app, { wgSlowOff: 0, killSwitchHangs: true });
    const began = Date.now();
    clickTrayItem('Beenden|Quit').catch(() => {});
    await exited;
    const took = Date.now() - began;
    expect(took).toBeGreaterThan(10000);
    expect(took).toBeLessThan(25000);
  });

  test('quitting lifts the block although the tunnel does not close', async ({ launchApp, mock }) => {
    test.setTimeout(90000);
    const { app, clickTrayItem, exited, events } = await up(launchApp, mock, { killSwitch: true });
    await set(app, { wgSlowOff: 120000 });
    const before = count(events, 'killswitch.disable');
    await app.evaluate(() => { globalThis.__gcE2E.wgWaits = true; globalThis.__gcE2E.monitor.stop(); globalThis.__gcE2E.monitor.onDisconnect(); }); // a connect is under way
    clickTrayItem('Beenden|Quit').catch(() => {});
    await exited;
    expect(count(events, 'killswitch.disable')).toBeGreaterThan(before);
  });
});
