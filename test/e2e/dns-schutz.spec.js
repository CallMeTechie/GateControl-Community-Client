'use strict';

const fs = require('fs');
const path = require('path');
const { test, expect } = require('./support/fixtures');
const { setupWithApiKey } = require('./support/ui');

// DNS-Schutz (the DNS filter of the VPN devices, plugin gatecontrol-dns,
// server from 1.264.0): the card on "Übersicht" and the tray entries exist
// only while GET permissions reports `vpnDns`; active with the durations the
// server allows, paused with the time left, "Wieder einschalten" and "+30
// Min.", the filter down with a Windows notification, pausing not allowed,
// a plugin in trouble and one that is switched off (as in GateControl Pro;
// the Community app shows the result of a change as a status line in the
// card, not as a toast). Selectors by id / class /
// data attributes; texts in both languages.

// The pinned core (core.ref) may be older than the DNS protection: nothing to test then.
const coreDir = (() => {
  try { return path.dirname(require.resolve('@gatecontrol/client-core/package.json', { paths: [path.join(__dirname, '..', '..')] })); } catch { return null; }
})();
const HAS_CORE = !!coreDir && fs.existsSync(path.join(coreDir, 'src', 'services', 'dns-protect.js'));
const HAS_PAGES = HAS_CORE && fs.readFileSync(path.join(coreDir, 'src', 'services', 'dns-protect.js'), 'utf8').includes('changePage(');

const CARD = '#dns-protect';
// where a failed change is told
const PAUSE_ERROR = '#dns-protect [data-msg="error"]';
const TOP = '#dns-protect-top';
const sent = (dns, method, route) => dns.log.filter((r) => r.method === method && r.route === route);
const refresh = (page) => page.evaluate(() => window.gatecontrol.dnsProtect.refresh());
// the entries of DNS-Schutz, with the line "Internet pausiert …" (Familie, plugin 1.1.0)
const trayDns = async (app) => (await app.trayLabels()).filter((l) => /DNS|^Internet (pausiert|paused)/.test(l));
/** Labels (and "enabled") of the submenu of "DNS-Schutz unterbrechen". */
const submenu = (app) => app.app.evaluate(() => {
  const item = globalThis.__gcE2E.trayMenu.items.find((i) => i.submenu && /DNS/.test(i.label));
  return item ? item.submenu.items.filter((i) => i.type !== 'separator').map((i) => [i.label, i.enabled]) : null;
});
const clickSubmenu = (app, pattern) => app.app.evaluate((_e, p) => {
  const item = globalThis.__gcE2E.trayMenu.items.find((i) => i.submenu && /DNS/.test(i.label));
  const hit = item && item.submenu.items.find((i) => new RegExp(p).test(i.label));
  if (!hit) return false;
  hit.click();
  return true;
}, pattern);

async function open(launchApp, mock) {
  const launched = await launchApp();
  await setupWithApiKey(launched.page, mock);
  // the setup ends on "Einstellungen"; the card sits on "Übersicht"
  await launched.page.locator('.nav-btn[data-page="status"]').click();
  return launched;
}

test.describe('dns-schutz', () => {
  test.skip(!HAS_CORE, 'core without DNS-Schutz (core.ref before services/dns-protect.js)');

  test('a server without DNS protection: no card, no tray entry, no error', async ({ launchApp, mock }) => {
    // before 1.264.0: permissions has no `vpnDns` at all
    const old = await open(launchApp, mock);
    await expect.poll(() => mock.count('/api/v1/client/permissions')).toBeGreaterThan(0);
    await expect(old.page.locator(CARD)).toBeHidden();
    await expect(old.page.locator(TOP)).toBeHidden();
    expect(await trayDns(old)).toEqual([]);
    await expect(old.page.locator('[data-msg="error"]')).toHaveCount(0);
  });

  test('no plugin / switched off (`vpnDns: null`): no card, the plugin is not asked', async ({ launchApp, mock }) => {
    const dns = mock.setDns({ filter: null });
    const { page, trayLabels } = await open(launchApp, mock);
    await expect.poll(() => mock.count('/api/v1/client/permissions')).toBeGreaterThan(0);
    await expect(page.locator(CARD)).toBeHidden();
    expect((await trayLabels()).filter((l) => /DNS/.test(l))).toEqual([]);
    expect(dns.log).toEqual([]);
  });

  test('active: counters, the allowed durations, pause, "+30 Min.", "Wieder einschalten"', async ({ launchApp, mock }) => {
    const dns = mock.setDns();
    const { page } = await open(launchApp, mock);
    const card = page.locator(CARD);
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute('data-state', 'active');
    await expect(card.locator('.card-title')).toHaveText(/DNS-Schutz|DNS protection/);
    await expect(card.locator('.dnsp-t .dnsp-desc')).toHaveText(/Werbung und Schadseiten werden gesperrt|Ads and malicious sites are blocked/);
    await expect(card.locator('[data-chip="active"]')).toHaveText(/^(aktiv|active)$/);
    await expect(card.locator('[data-kv="queries"] dd')).toHaveText(/^2[.,]106$/);
    await expect(card.locator('[data-kv="blocked"] dd')).toHaveText('318');
    await expect(card.locator('[data-kv="percent"] dd')).toHaveText(/^15[.,]1\s?%$/);
    // the plugin is asked in the app's language
    expect(['de', 'en']).toContain(sent(dns, 'GET', 'status')[0].lang);

    // 5 / 30 / 60 as the server offers them, no "4 Std.", "Bis ich wieder einschalte" greyed
    await expect(card.locator('[data-act^="pause-"]')).toHaveCount(4);
    for (const m of [5, 30, 60]) await expect(card.locator(`[data-act="pause-${m}"]`)).toBeEnabled();
    await expect(card.locator('[data-act="pause-forever"]')).toBeDisabled();
    await expect(card).toContainText(/hat dein Admin nicht freigegeben|Your admin has not enabled/);

    // next to it: the top blocked domains
    const top = page.locator(TOP);
    await expect(top).toBeVisible();
    await expect(top.locator('li')).toHaveCount(3);
    await expect(top.locator('li').first().locator('.dnsp-dom')).toHaveText('googlesyndication.com');
    await expect(top.locator('li').first().locator('.dnsp-cnt')).toHaveText('74');

    // pause for 30 minutes: one call, the card follows the answer
    await card.locator('[data-act="pause-30"]').click();
    await expect(card).toHaveAttribute('data-state', 'paused');
    expect(sent(dns, 'POST', 'pause').map((r) => r.body)).toEqual([{ minutes: 30 }]);
    await expect(card.locator('[data-chip="paused"]')).toHaveText(/^(unterbrochen|paused)·(29:5\d|30:00)$/);
    await expect(card.locator('.dnsp-t .dnsp-desc')).toHaveText(/Unterbrochen bis \d\d:\d\d Uhr · schaltet sich von selbst ein|Paused until \d\d:\d\d · switches itself back on/);
    await expect(card.locator('[data-note="pause"]')).toHaveText(/Unterbrochen von dir um \d\d:\d\d für 30 Minuten\. Solange wird auf diesem Gerät nichts gesperrt\.|Paused by you at \d\d:\d\d for 30 minutes\. Nothing is blocked on this device meanwhile\./);
    await expect(page.locator('#dns-protect [data-msg="success"]')).toContainText(/DNS-Schutz unterbrochen|DNS protection paused/);
    // the time left counts down
    const first = await card.locator('.dnsp-cd [data-cd]').textContent();
    await expect.poll(() => card.locator('.dnsp-cd [data-cd]').textContent(), { timeout: 5000 }).not.toBe(first);

    // "+30 Min.": from the end of the running pause; a second one is longer than the server allows
    await card.locator('[data-act="extend"]').click();
    await expect(card.locator('[data-chip="paused"]')).toHaveText(/·(59:\d\d|1:00:00)$/);
    expect(sent(dns, 'POST', 'pause').at(-1).body).toEqual({ extend: 30 });
    // the note names the whole duration (plugin 1.1.0: `pause.minutes`)
    await expect(card.locator('[data-note="pause"]')).toHaveText(/für 1 Stunde\.|for 1 hour\./);
    await card.locator('[data-act="extend"]').click();
    await expect(page.locator('#dns-protect [data-msg="error"]')).toContainText('Länger als 60 Minuten ist nicht erlaubt.');
    await expect(card).toHaveAttribute('data-state', 'paused');

    // back on
    await card.locator('[data-act="resume"]').click();
    await expect(card).toHaveAttribute('data-state', 'active');
    expect(sent(dns, 'POST', 'resume')).toHaveLength(1);
    await expect(card.locator('[data-act="pause-30"]')).toBeEnabled();
  });

  test('keyboard: the buttons are reached by Tab and the focus stays on the card after a change', async ({ launchApp, mock }) => {
    mock.setDns();
    const { page } = await open(launchApp, mock);
    const card = page.locator(CARD);
    await card.locator('[data-act="pause-5"]').focus();
    await page.keyboard.press('Tab');
    await expect(card.locator('[data-act="pause-30"]')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(card).toHaveAttribute('data-state', 'paused');
    expect(await page.evaluate(() => !!document.activeElement.closest('#dns-protect'))).toBe(true);
    await expect(card.locator('[data-act="resume"]')).toBeFocused();
  });

  test('tray: the state, "DNS-Schutz unterbrechen" with the durations, "wieder einschalten"', async ({ launchApp, mock }) => {
    const dns = mock.setDns();
    const launched = await open(launchApp, mock);
    const { page } = launched;
    await expect(page.locator(CARD)).toHaveAttribute('data-state', 'active');
    await expect.poll(() => trayDns(launched)).toEqual(expect.arrayContaining([expect.stringMatching(/^(DNS-Schutz: aktiv|DNS protection: active)$/), expect.stringMatching(/^(DNS-Schutz unterbrechen|Pause DNS protection)$/)]));
    expect(await trayDns(launched)).toHaveLength(2);
    const sub = await submenu(launched);
    expect(sub.map((x) => x[0])).toEqual([
      expect.stringMatching(/^5 (Minuten|minutes)$/), expect.stringMatching(/^30 (Minuten|minutes)$/), expect.stringMatching(/^1 (Stunde|hour)$/),
      expect.stringMatching(/^(Bis ich wieder einschalte|Until I switch it back on)$/),
    ]);
    expect(sub.map((x) => x[1])).toEqual([true, true, true, false]);

    // a duration from the tray: the card in the window follows
    expect(await clickSubmenu(launched, '^30 ')).toBe(true);
    await expect(page.locator(CARD)).toHaveAttribute('data-state', 'paused');
    expect(sent(dns, 'POST', 'pause').map((r) => r.body)).toEqual([{ minutes: 30 }]);
    await expect.poll(() => trayDns(launched)).toEqual([
      expect.stringMatching(/^(DNS-Schutz: unterbrochen bis|DNS protection: paused until) \d\d:\d\d$/),
      expect.stringMatching(/^(DNS-Schutz wieder einschalten|Switch DNS protection back on)$/),
    ]);
    expect(await launched.clickTrayItem('wieder einschalten|back on')).toBe(true);
    await expect(page.locator(CARD)).toHaveAttribute('data-state', 'active');
    await expect.poll(() => trayDns(launched)).toHaveLength(2);
  });

  test('an admin\'s server: "4 Std." and "Bis ich wieder einschalte" are offered', async ({ launchApp, mock }) => {
    const dns = mock.setDns({ may: { durations: [5, 30, 60, 240], maxMinutes: 10080, forever: true } });
    const launched = await open(launchApp, mock);
    const card = launched.page.locator(CARD);
    await expect(card.locator('[data-act^="pause-"]')).toHaveCount(5);
    await expect(card.locator('[data-act="pause-240"]')).toBeEnabled();
    expect((await submenu(launched)).map((x) => x[1])).toEqual([true, true, true, true, true]);
    await card.locator('[data-act="pause-forever"]').click();
    await expect(card).toHaveAttribute('data-state', 'paused');
    expect(sent(dns, 'POST', 'pause').at(-1).body).toEqual({ forever: true });
    // no end: no time left, no "+30 Min."
    await expect(card.locator('.dnsp-t .dnsp-desc')).toHaveText(/Unterbrochen, bis du wieder einschaltest|Paused until you switch it back on/);
    await expect(card.locator('[data-cd]')).toHaveCount(0);
    await expect(card.locator('[data-act="extend"]')).toHaveCount(0);
    await expect(card.locator('[data-act="resume"]')).toBeVisible();
    await expect.poll(() => trayDns(launched)).toEqual([expect.stringMatching(/^(DNS-Schutz: unterbrochen|DNS protection: paused)$/), expect.stringMatching(/einschalten|back on/)]);
  });

  test('the filter fails: the warning, no buttons, one tray line and a Windows notification', async ({ launchApp, mock }) => {
    const dns = mock.setDns();
    const launched = await open(launchApp, mock);
    const { page, app } = launched;
    const card = page.locator(CARD);
    await expect(card).toHaveAttribute('data-state', 'active');

    dns.filter = 'fallback';
    await refresh(page);
    await expect(card).toHaveAttribute('data-state', 'fallback');
    await expect(card.locator('[data-chip="fallback"]')).toHaveText(/^(ungefiltert|unfiltered)$/);
    await expect(card.locator('.dnsp-t .dnsp-desc')).toHaveText(/Ausgefallen seit \d\d:\d\d Uhr|Down since \d\d:\d\d/);
    await expect(card.locator('.notice-err')).toContainText(/Der Filter auf dem Server antwortet nicht\.|The filter on the server is not answering\./);
    await expect(card.locator('button')).toHaveCount(0);
    await expect(card.locator('[data-kv]')).toHaveCount(3);
    await expect.poll(() => trayDns(launched)).toEqual([expect.stringMatching(/^(DNS-Schutz: ausgefallen \(ungefiltert\)|DNS protection: down \(unfiltered\))$/)]);
    // announced once, by the app (the plugin tells only admins)
    const toasts = () => app.evaluate(() => globalThis.__gcE2E.toasts.map((x) => x.text).filter((x) => /Filter ausgefallen|filter down/.test(x)));
    await expect.poll(toasts).toHaveLength(1);
    await refresh(page);
    expect(await toasts()).toHaveLength(1);

    // it runs again: the card is back to normal
    dns.filter = 'filtering';
    await refresh(page);
    await expect(card).toHaveAttribute('data-state', 'active');
    await expect(card.locator('[data-act="pause-30"]')).toBeEnabled();
  });

  test('pausing not allowed: the state and the reason, no button, no tray entry to pause', async ({ launchApp, mock }) => {
    const dns = mock.setDns({ may: { reason: 'profile' } });
    const launched = await open(launchApp, mock);
    const card = launched.page.locator(CARD);
    await expect(card).toHaveAttribute('data-state', 'active');
    await expect(card.locator('.notice-info')).toContainText(/Unterbrechen nicht erlaubt\..*Für dein Profil hat der Admin das Unterbrechen gesperrt\.|Pausing is not allowed\..*The admin has locked pausing for your profile\./);
    await expect(card.locator('button')).toHaveCount(0);
    await expect.poll(() => trayDns(launched)).toEqual([expect.stringMatching(/^(DNS-Schutz: aktiv|DNS protection: active)$/)]);

    dns.may.reason = 'admins_only';
    await refresh(launched.page);
    await expect(card.locator('.notice-info')).toContainText(/Unterbrechen dürfen hier nur Admins\.|Only admins may pause here\./);
    await expect(card.locator('button')).toHaveCount(0);
  });

  test('"Internet pausiert" (Familie, plugin 1.1.0): a note until when, no durations, a tray line', async ({ launchApp, mock }) => {
    const dns = mock.setDns({ internet: Date.now() + 45 * 60000 });
    const launched = await open(launchApp, mock);
    const card = launched.page.locator(CARD);
    await expect(card).toHaveAttribute('data-state', 'active');
    await expect(card.locator('[data-chip="active"]')).toBeVisible();
    const banner = card.locator('.notice-warn');
    await expect(banner).toContainText(/Internet pausiert bis \d\d:\d\d Uhr|Internet paused until \d\d:\d\d/);
    await expect(banner).toContainText(/Den Schutz zu unterbrechen ändert daran nichts\.|Pausing the protection does not change that\./);
    await expect(card.locator('button')).toHaveCount(0);
    await expect(card.locator('[data-kv]')).toHaveCount(3);
    await expect.poll(() => trayDns(launched)).toEqual([
      expect.stringMatching(/^(DNS-Schutz: aktiv|DNS protection: active)$/),
      expect.stringMatching(/^(Internet pausiert bis \d\d:\d\d \(Familie\)|Internet paused until \d\d:\d\d \(Family\))$/),
    ]);

    // paused before the internet pause began: the pause with its buttons, and the note
    dns.internet = null;
    await refresh(launched.page);
    await card.locator('[data-act="pause-30"]').click();
    await expect(card).toHaveAttribute('data-state', 'paused');
    dns.internet = Date.now() + 45 * 60000;
    await refresh(launched.page);
    await expect(card.locator('.notice-warn')).toContainText(/Internet pausiert bis|Internet paused until/);
    await expect(card.locator('[data-act="resume"]')).toBeVisible();
    await expect.poll(() => trayDns(launched)).toEqual([
      expect.stringMatching(/^(DNS-Schutz: unterbrochen bis|DNS protection: paused until) \d\d:\d\d$/),
      expect.stringMatching(/^(Internet pausiert bis|Internet paused until) /),
      expect.stringMatching(/^(DNS-Schutz wieder einschalten|Switch DNS protection back on)$/),
    ]);
    // back on: active, still nothing to pause
    await card.locator('[data-act="resume"]').click();
    await expect(card).toHaveAttribute('data-state', 'active');
    await expect(card.locator('button')).toHaveCount(0);

    // the pause is over (Familie): the durations are back
    dns.internet = null;
    await refresh(launched.page);
    await expect(card.locator('.notice-warn')).toHaveCount(0);
    await expect(card.locator('[data-act="pause-30"]')).toBeEnabled();
    await expect.poll(() => trayDns(launched)).toHaveLength(2);
  });

  test('a profile shared with the home network (plugin 1.2.0): "gilt zu Hause und unterwegs"', async ({ launchApp, mock }) => {
    const dns = mock.setDns({ profile: { id: 'p1', name: 'Kinder', safeSearch: true, home: true } });
    const { page } = await open(launchApp, mock);
    const card = page.locator(CARD);
    await expect(card.locator('[data-note="home"]')).toHaveText(/^(Profil „Kinder“ · gilt zu Hause und unterwegs|Profile “Kinder” · holds at home and on the road)$/);
    dns.profile = { id: 'p1', name: 'Kinder', safeSearch: true };
    await refresh(page);
    await expect(card).toHaveAttribute('data-state', 'active');
    await expect(card.locator('[data-note="home"]')).toHaveCount(0);
  });

  test('a device with its own DNS server: "nicht gefiltert", nothing to pause', async ({ launchApp, mock }) => {
    mock.setDns({ device: { peerId: 21, name: 'Annas Laptop', platform: 'windows', state: 'ownDns', ownDns: '1.1.1.1' } });
    const launched = await open(launchApp, mock);
    const card = launched.page.locator(CARD);
    await expect(card).toHaveAttribute('data-state', 'unfiltered');
    await expect(card.locator('.dnsp-t .dnsp-desc')).toContainText('1.1.1.1');
    await expect(card.locator('button')).toHaveCount(0);
    await expect(card.locator('[data-kv]')).toHaveCount(0);
    await expect(launched.page.locator(TOP)).toBeHidden();
    await expect.poll(() => trayDns(launched)).toHaveLength(1);
  });

  test('the plugin in trouble: the last state with a note; never reached: "nicht erreichbar" and "Erneut versuchen"', async ({ launchApp, mock }) => {
    const dns = mock.setDns();
    dns.fail = { status: 503, code: 'not_running' };
    const { page } = await open(launchApp, mock);
    const card = page.locator(CARD);
    await expect(card).toHaveAttribute('data-state', 'error');
    await expect(card.locator('.dnsp-t .dnsp-desc')).toHaveText(/Der DNS-Schutz ist gerade nicht erreichbar\.|DNS protection cannot be reached right now\./);
    await expect(card.locator('[data-kv]')).toHaveCount(0);
    await expect(page.locator(TOP)).toBeHidden();

    dns.fail = null;
    await card.locator('[data-act="retry"]').click();
    await expect(card).toHaveAttribute('data-state', 'active');

    // trouble later: the card stays with what it showed, and says so
    dns.fail = { status: 502, code: 'plugin_error' };
    await refresh(page);
    await expect(card).toHaveAttribute('data-state', 'active');
    await expect(card).toContainText(/du siehst den zuletzt geladenen Stand|you are seeing the last loaded state/);
    // a change then fails with the app's own sentence, not a code
    await card.locator('[data-act="pause-5"]').click();
    await expect(page.locator('#dns-protect [data-msg="error"]')).toContainText(/Der Filter-Dienst antwortet gerade nicht|The filter service is not answering right now/);
    await expect(card).toHaveAttribute('data-state', 'active');
  });

  test('the plugin goes away (the core\'s 404) or answers 404 itself (unknown device)', async ({ launchApp, mock }) => {
    const dns = mock.setDns();
    const launched = await open(launchApp, mock);
    const { page } = launched;
    const card = page.locator(CARD);
    await expect(card).toHaveAttribute('data-state', 'active');
    // the plugin's own 404 with its sentence: the card stays, the sentence is shown, the status asked again
    dns.fail = { status: 404, code: 'not_found', error: 'Dieses Gerät kennt der DNS-Schutz nicht.' };
    const asked = sent(dns, 'GET', 'status').length;
    await card.locator('[data-act="pause-5"]').click();
    await expect(page.locator(PAUSE_ERROR)).toContainText('Dieses Gerät kennt der DNS-Schutz nicht.');
    await expect.poll(() => sent(dns, 'GET', 'status').length).toBeGreaterThan(asked);
    await expect(card).toBeVisible();
    // the core: plugin not available (server 1.301.0) → no card, no tray entries, permissions asked again
    dns.fail = { status: 404, code: 'not_found', reason: 'plugin_unavailable' };
    dns.filter = null;
    const perms = mock.count('/api/v1/client/permissions');
    await refresh(page);
    await expect(card).toBeHidden();
    await expect(page.locator(TOP)).toBeHidden();
    await expect.poll(() => trayDns(launched)).toEqual([]);
    await expect.poll(() => mock.count('/api/v1/client/permissions')).toBeGreaterThan(perms);
  });

  test('switched off while the app runs: the card and the tray entries go', async ({ launchApp, mock }) => {
    const dns = mock.setDns();
    const launched = await open(launchApp, mock);
    const card = launched.page.locator(CARD);
    await expect(card).toHaveAttribute('data-state', 'active');
    dns.filter = null; // permissions: vpnDns null; the plugin: 409 off
    await card.locator('[data-act="pause-5"]').click();
    await expect(card).toBeHidden();
    await expect(launched.page.locator(TOP)).toBeHidden();
    await expect.poll(() => trayDns(launched)).toEqual([]);
  });
});

// ─── "Eine Seite geht nicht?" (plugin 1.3.0) ───
test.describe('one page for a while', () => {
  test.skip(!HAS_PAGES, 'core without single pages (core.ref before changePage)');
  const PAGES = '#dns-pages';
  const at = (page, act) => page.locator(`${PAGES} [data-act="${act}"]`);

  test('an older plugin: nothing; offered: what was last blocked, allow, time left, end', async ({ launchApp, mock }) => {
    const dns = mock.setDns();
    const { page } = await open(launchApp, mock);
    await expect(page.locator(CARD)).toBeVisible();
    await expect(page.locator(PAGES)).toBeHidden();
    expect(sent(dns, 'GET', 'pages/recent')).toEqual([]);

    dns.pages = { recent: [{ domain: 'pay.shop.example', list: 'ads', can: 'allow' }, { domain: 'phish.example', list: 'malware', danger: true, can: 'no' }] };
    await refresh(page);
    await expect(page.locator(`${PAGES} [data-recent]`)).toHaveCount(2);
    await at(page, 'recent:phish.example').click();
    await expect(page.locator(`${PAGES} .dnsq-more`)).toContainText(/Als gefährlich gemeldet|Reported as dangerous/);
    await expect(at(page, 'danger')).toHaveCount(0);
    await at(page, 'close').click();
    await at(page, 'recent:pay.shop.example').click();
    await at(page, 'for').selectOption('15');
    await at(page, 'go').click();
    await expect.poll(() => sent(dns, 'POST', 'pages/allow').map((r) => r.body)).toEqual([{ domain: 'pay.shop.example', for: 15 }]);
    await expect(page.locator(`${PAGES} [data-recent="pay.shop.example"]`)).toContainText(/erlaubt|allowed/);
    await expect(at(page, 'recent:pay.shop.example')).toHaveCount(0);
    await expect(page.locator(`${PAGES} [data-card="running"]`)).toContainText(/noch 15 Minuten|15 minutes left/);
    await expect(page.locator(CARD)).toHaveAttribute('data-state', 'active');
    await at(page, 'end-1').click();
    await expect(page.locator(`${PAGES} [data-card="running"]`)).toHaveCount(0);
  });

  test('at home without the VPN: nothing of it with an older server or plugin; offered: this PC is asked for', async ({ launchApp, mock }) => {
    const dns = mock.setDns();
    dns.pages = { recent: [{ domain: 'pay.shop.example', list: 'ads', can: 'allow' }] };
    const { page } = await open(launchApp, mock);
    await expect(at(page, 'recent:pay.shop.example')).toBeVisible();
    await expect(page.locator(`${PAGES} [data-card="home"]`)).toHaveCount(0);
    await expect(at(page, 'request')).toHaveCount(0);
    expect(mock.requests.filter((r) => /pages\/home-/.test(r.path))).toEqual([]);

    dns.home = { state: 'unassigned' };
    await refresh(page);
    await expect(page.locator(`${PAGES} [data-card="home"]`)).toBeVisible();
    await expect(at(page, 'request')).toBeVisible();
    await expect(at(page, 'recent:pay.shop.example')).toHaveCount(0);
  });

  test('a typed address survives the redraw; a refusal is said in the server\'s words', async ({ launchApp, mock }) => {
    const dns = mock.setDns();
    dns.pages = { recent: [], can: 'allow' };
    const { page } = await open(launchApp, mock);
    await at(page, 'type-own').fill('https://shop.example/x');
    await refresh(page);
    await expect(at(page, 'type-own')).toHaveValue('https://shop.example/x');
    await expect(at(page, 'type-own')).toBeFocused();
    await at(page, 'type-own').press('Enter');
    dns.pages.refuse = { status: 409, code: 'page_limit', error: 'Auf diesem Gerät sind schon zehn Seiten erlaubt.' };
    await at(page, 'go').click();
    await expect(page.locator(`${PAGES} [data-msg="error"]`)).toContainText('schon zehn Seiten');
  });

  test('a child asks and may not pause the protection; a parent answers', async ({ launchApp, mock }) => {
    const dns = mock.setDns({ may: { reason: 'children' } });
    dns.pages = { mode: 'ask', recent: [{ domain: 'spiele.example', list: 'ads', can: 'ask' }] };
    const { page } = await open(launchApp, mock);
    await expect(page.locator(CARD)).toContainText(/nur deine Eltern|Only your parents/);
    await at(page, 'recent:spiele.example').click();
    await expect(at(page, 'for')).toHaveCount(0);
    await at(page, 'go').click();
    await expect(page.locator(`${PAGES} [data-card="asks"]`)).toContainText('spiele.example');
    expect(sent(dns, 'POST', 'pages/allow')).toEqual([]);

    dns.pages = { mode: 'allow', recent: [], inbox: [{ id: 3, domain: 'spiele.example', list: 'ads', state: 'open', at: new Date().toISOString(), expiresAt: null, device: { peerId: 30, name: 'Mias Tablet' }, userId: 5, name: 'Mia', by: null, until: null, can: 'no', danger: true }] };
    await refresh(page);
    const q = page.locator(`${PAGES} [data-card="ask-3"]`);
    await expect(q).toContainText(/Als gefährlich gemeldet|Reported as dangerous/);
    await expect(at(page, 'yes-3')).toHaveCount(0);
    dns.pages.inbox = [{ ...dns.pages.inbox[0], can: 'allow', danger: false, list: null }];
    await refresh(page);
    await expect(at(page, 'yes-3')).toBeVisible();
    await expect(q).not.toContainText(/gesperrt durch|blocked by/);
    await at(page, 'no-3').click();
    await expect.poll(() => sent(dns, 'POST', 'pages/answer').map((r) => r.body)).toEqual([{ id: 3, allow: false }]);
    await expect(page.locator(`${PAGES} [data-card="ask-3"]`)).toHaveCount(0);
  });

  test('what a parent picked holds while the list is drawn again: how long, for which question, for which child', async ({ launchApp, mock }) => {
    const dns = mock.setDns();
    const q = (id, name) => ({ id, domain: `seite${id}.example`, list: 'ads', state: 'open', at: new Date().toISOString(), expiresAt: null, device: { peerId: 30 + id, name: `${name}s Tablet` }, userId: id, name, by: null, until: null, can: 'allow', danger: false });
    const kid = (id, name) => ({ userId: id, name, devices: [{ peerId: 30 + id, name: 'Tablet' }], running: [] });
    dns.pages = { mode: 'allow', recent: [], inbox: [q(3, 'Mia'), q(4, 'Ben')], children: [kid(3, 'Mia'), kid(4, 'Ben')] };
    const { page } = await open(launchApp, mock);
    await at(page, 'for-4').selectOption('15');
    await at(page, 'child').selectOption('34');
    await page.evaluate(() => { document.querySelector('#dns-pages [data-act="for-4"]').focus(); document.querySelector('#dns-pages [data-act="for-4"]').id = 'old'; });
    await refresh(page);
    await expect(page.locator('#old')).toHaveCount(0); // drawn again
    await expect(at(page, 'for-4')).toBeFocused();
    await expect(at(page, 'for-4')).toHaveValue('15');
    await expect(at(page, 'for-3')).toHaveValue('60');
    await at(page, 'type-child').fill('shop.example');
    await at(page, 'check-child').click();
    await expect(page.locator(`${PAGES} .dnsq-more`)).toContainText('Ben · Tablet');
    // another child: the answer for the one before is gone
    await at(page, 'child').selectOption('33');
    await expect(page.locator(`${PAGES} .dnsq-more`)).toHaveCount(0);
    await at(page, 'yes-4').click();
    await expect.poll(() => sent(dns, 'POST', 'pages/answer').map((r) => r.body)).toEqual([{ id: 4, allow: true, for: 15 }]);
    expect(sent(dns, 'POST', 'pages/check').map((r) => r.body)).toEqual([{ domain: 'shop.example', peerId: 34 }]);
  });
});
