'use strict';

const fs = require('fs');
const path = require('path');
const { test, expect } = require('./support/fixtures');
const { setupWithApiKey } = require('./support/ui');

// The package of the master password holds no key: said only for the right password, with what helps; opened by Windows Hello
// the same password typed once more mends it. Trusted people of a time are asked about once.
// GC_E2E_SHOTS=<folder>: screenshots of the real pages, light and dark.

const MASTER = 'Sonnenblume-Kanu-Turm-47';
const SHOTS = process.env.GC_E2E_SHOTS || null;
const ROOT = path.join(__dirname, '..', '..');

function coreDir() {
  try { return path.dirname(require.resolve('@gatecontrol/client-core/package.json', { paths: [ROOT] })); } catch { return path.join(ROOT, '..', 'gatecontrol-client-core'); }
}
const vc = () => require(path.join(coreDir(), 'src', 'utils', 'vault-crypto'));
const lib = () => require(require.resolve('libsodium-wrappers-sumo', { paths: [fs.realpathSync(coreDir()), ROOT] }));

async function shots(page, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const theme of ['light', 'dark']) {
    await page.evaluate((th) => { if (th === 'light') document.documentElement.setAttribute('data-theme', 'light'); else document.documentElement.removeAttribute('data-theme'); }, theme);
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(SHOTS, `${name}-${theme}.png`) });
  }
}

async function setupVault(page) {
  if (SHOTS) await page.evaluate(() => window.gatecontrol.locale.set('de'));
  await expect.poll(() => page.evaluate(() => window.gatecontrol.vault.status().then((s) => s.account))).toBe('none');
  await page.locator('#nav-vault').click();
  await page.locator('#vault-setup-start').click();
  await page.locator('#vault-pw-new').fill(MASTER);
  await page.locator('#vault-pw-repeat').fill(MASTER);
  await page.locator('#vault-setup-next').click();
  await expect(page.locator('#vault-recovery-key span')).toHaveCount(14);
  const key = (await page.locator('#vault-recovery-key span').allTextContents()).join('-');
  await page.locator('#vault-recovery-ok').check();
  await page.locator('#vault-recovery-next').click();
  await page.locator('#vault-setup-finish').click();
  await expect(page.locator('#vault-list')).toBeVisible();
  return key;
}

test.describe('a package without a key', () => {
  test('a wrong password is wrong, the right one says what helps; Windows Hello opens, the password once more mends it', async ({ launchApp, mock }) => {
    const v = mock.setVault();
    const { app, page } = await launchApp();
    await setupWithApiKey(page, mock);
    await setupVault(page);
    await app.evaluate(() => globalThis.__gcE2E.useFakeHello());
    expect((await page.evaluate((pw) => window.gatecontrol.vault.setHello(true, pw), MASTER)).ok).toBe(true);

    const sodium = lib();
    await sodium.ready;
    await vc().ready();
    const acc = v.srv.accounts.get(3);
    const nonce = sodium.randombytes_buf(24);
    const sealed = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(new Uint8Array(32), Buffer.from(vc().AD.userKeyPw), null, nonce, vc().masterKey(MASTER, acc.kdf));
    v.srv.accounts.set(3, { ...acc, userKeyPw: vc().b64(Uint8Array.from([1, ...nonce, ...sealed])), rev: acc.rev + 1, seq: ++v.srv.seq });
    await page.evaluate(() => window.gatecontrol.vault.sync());
    const before = v.srv.accounts.get(3).userKeyPw;

    await page.locator('#vault-lock').click();
    await page.locator('#vault-unlock-pw').fill('falsch-falsch-falsch');
    await page.locator('#vault-unlock').click();
    await expect(page.locator('#page-vault .vt-err')).not.toBeEmpty();
    await expect(page.locator('#vault-damaged')).toHaveCount(0);
    await page.locator('#vault-unlock-pw').fill(MASTER);
    await page.locator('#vault-unlock').click();
    await expect(page.locator('#vault-damaged')).toBeVisible();
    await expect(page.locator('#vault-unlock-hello')).toBeVisible();
    await shots(page, 'vault-schluessel-leer');
    // the other way out is one click away
    await page.locator('#vault-damaged-recover').click();
    await expect(page.locator('#vault-recover-key')).toBeVisible();
    await page.locator('.vt-form-acts .btn-ghost').first().click();

    await page.locator('#vault-unlock-hello').click();
    await expect(page.locator('#vault-damaged-banner')).toBeVisible();
    await shots(page, 'vault-schluessel-leer-offen');
    expect(v.srv.accounts.get(3).userKeyPw).toBe(before);
    // the key kept here may be the last one: turned off only when the person says so
    await page.locator('#vault-more').click();
    await page.locator('#vault-menu-settings').click();
    await page.locator('#vault-hello').click();
    await expect(page.locator('.vt-dialog')).toBeVisible();
    await shots(page, 'vault-abschalten-fragen');
    await page.locator('.vt-dialog .btn-ghost').first().click();
    await expect(page.locator('#vault-hello')).toHaveAttribute('aria-checked', 'true');
    await page.locator('#vault-damaged-fix').click();
    await shots(page, 'vault-schluessel-neu-speichern');
    await page.locator('#vault-repair-pw').fill('falsch-falsch-falsch');
    await page.locator('#vault-repair-go').click();
    await expect(page.locator('.vt-dialog .vt-err')).not.toBeEmpty();
    expect(v.srv.accounts.get(3).userKeyPw).toBe(before);
    await page.locator('#vault-repair-pw').fill(MASTER);
    await page.locator('#vault-repair-go').click();
    await expect(page.locator('#vault-damaged-banner')).toHaveCount(0);
    expect(v.srv.accounts.get(3).userKeyPw).not.toBe(before);
    await page.locator('#vault-lock').click();
    await page.locator('#vault-unlock-pw').fill(MASTER);
    await page.locator('#vault-unlock').click();
    await expect(page.locator('#vault-lock')).toBeVisible();
  });

  test('trusted people named in the time: asked once, set up again after comparing the safety number, or not wanted', async ({ launchApp, mock }) => {
    const v = mock.setVault();
    const { app, page } = await launchApp();
    await setupWithApiKey(page, mock);
    await setupVault(page);
    // the time is not set in what is shipped: nobody is asked
    await expect(page.locator('#vault-em-banner')).toHaveCount(0);
    const sodium = lib();
    await sodium.ready;
    const key = (await page.evaluate(() => window.gatecontrol.vault.people())).people.find((p) => p.id === 2);
    test.skip(!key, 'the mock server has no other person');
    if (!key.safetyNumber) {
      const pair = sodium.crypto_box_keypair();
      v.srv.accounts.set(2, { ...v.srv.accounts.get(3), userId: 2, publicKey: vc().b64(pair.publicKey), seq: ++v.srv.seq });
    }
    const person = (await page.evaluate(() => window.gatecontrol.vault.people())).people.find((p) => p.id === 2);
    const made = await page.evaluate((p) => window.gatecontrol.vault.emergencyAdd(p.id, 48, p.safetyNumber), person);
    expect(made.ok, JSON.stringify(made)).toBe(true);
    await app.evaluate((_e, file) => {
      const P = process.mainModule.require(file).prototype;
      const { status, emergency } = P;
      const set = (s) => { s._emergencyCheck = { from: 0, until: Date.now() + 86400000 }; };
      P.status = function () { set(this); return status.call(this); };
      P.emergency = function () { set(this); return emergency.call(this); };
    }, path.join(coreDir(), 'src', 'services', 'vault.js'));
    await page.locator('#vault-lock').click();
    await page.locator('#vault-unlock-pw').fill(MASTER);
    await page.locator('#vault-unlock').click();
    await expect(page.locator('#vault-em-banner')).toBeVisible();
    await page.locator('#vault-em-show').click();
    const card = page.locator(`[data-check="${made.emergency.id}"]`);
    await expect(card).toBeVisible();
    await shots(page, 'vault-notfallzugang-pruefen');
    const before = v.srv.emergency.get(made.emergency.id).sealedKey;
    await card.locator('.btn-pri').click();
    const go = page.locator('.vt-dialog .btn-pri');
    await expect(go).toBeDisabled();
    await expect(page.locator('#vault-em-compared')).not.toBeChecked();
    await page.locator('#vault-em-compared').check();
    await shots(page, 'vault-notfallzugang-neu');
    await go.click();
    await expect(card).toHaveCount(0);
    const row = v.srv.emergency.get(made.emergency.id);
    expect([row.waitHours, row.sealedKey === before]).toEqual([48, false]);
  });

  test('another recovery key: the master password first, it counts once it is kept, a lock drops it', async ({ launchApp, mock }) => {
    const v = mock.setVault();
    const { page } = await launchApp();
    await setupWithApiKey(page, mock);
    await setupVault(page);
    const before = v.srv.accounts.get(3).userKeyRk;
    const open = async () => { await page.locator('#vault-more').click(); await page.locator('#vault-menu-settings').click(); await expect(page.locator('#vault-newrk')).toBeDisabled(); };
    await open();
    await page.locator('#vault-newrk-pw').fill('falsch-falsch-falsch');
    await page.locator('#vault-newrk').scrollIntoViewIfNeeded();
    await shots(page, 'vault-neuer-schluessel-1');
    await page.locator('#vault-newrk').click();
    await expect(page.locator('#vault-settings .vt-err').filter({ hasText: /./ })).toHaveCount(1);
    await expect(page.locator('#vault-recovery-key')).toHaveCount(0);
    const show = async () => { await page.locator('#vault-newrk-pw').fill(MASTER); await page.locator('#vault-newrk').click(); await expect(page.locator('#vault-recovery-key span')).toHaveCount(14); };
    await show();
    await expect(page.locator('#vault-recovery-note')).toBeVisible();
    await expect(page.locator('#vault-recovery-ok')).not.toBeChecked();
    await expect(page.locator('#vault-recovery-next')).toBeDisabled();
    await shots(page, 'vault-neuer-schluessel-2');
    // locked meanwhile: said, and nothing changed
    await page.evaluate(() => window.gatecontrol.vault.lock());
    await expect(page.locator('#page-vault .vt-err')).not.toBeEmpty();
    await expect(page.locator('#vault-recovery-key')).toHaveCount(0);
    await shots(page, 'vault-neuer-schluessel-3');
    expect(v.srv.accounts.get(3).userKeyRk).toBe(before);
    await page.locator('#vault-unlock-pw').fill(MASTER);
    await page.locator('#vault-unlock').click();
    await expect(page.locator('#vault-lock')).toBeVisible();
    if (!await page.locator('#vault-newrk').count()) await open();
    // cancelled
    await show();
    await page.locator('.vt-gate-card .btn-ghost').click();
    await expect(page.locator('#vault-newrk')).toBeVisible();
    expect(v.srv.accounts.get(3).userKeyRk).toBe(before);
    // kept
    await show();
    const key = (await page.locator('#vault-recovery-key span').allTextContents()).join('-');
    await page.locator('#vault-recovery-ok').check();
    await page.locator('#vault-recovery-next').click();
    await expect(page.locator('#vault-newrk')).toBeVisible();
    await lib().ready;
    await vc().ready();
    expect(v.srv.accounts.get(3).userKeyRk).not.toBe(before);
    vc().unlockWithRecovery(v.srv.accounts.get(3), key);
    vc().unlock(v.srv.accounts.get(3), MASTER);
  });

  test('the settings page: what is typed while its answers are on the way stays', async ({ launchApp, mock }) => {
    mock.setVault();
    const { app, page } = await launchApp();
    await setupWithApiKey(page, mock);
    await setupVault(page);
    // the page asks for the settings and for Windows Hello when it opens: both answers wait here until something is typed
    await app.evaluate(({ ipcMain }) => {
      let free;
      const gate = new Promise((r) => { free = r; });
      global.gcGate = { free, done: 0, asked: 0 };
      for (const c of ['vault:settings:get', 'vault:hello:check']) {
        const f = ipcMain._invokeHandlers.get(c);
        if (!f) throw new Error(`no handler ${c}`);
        ipcMain._invokeHandlers.set(c, async (...a) => { global.gcGate.asked++; await gate; try { return await f(...a); } finally { global.gcGate.done++; } });
      }
    });
    await page.locator('#vault-more').click();
    await page.locator('#vault-menu-settings').click();
    await expect.poll(() => app.evaluate(() => global.gcGate.asked)).toBe(2);
    await page.locator('#vault-pw-current').fill('erstes');
    await page.locator('#vault-newrk-pw').fill(MASTER);
    await expect(page.locator('#vault-newrk')).toBeEnabled();
    await app.evaluate(() => global.gcGate.free());
    await expect.poll(() => app.evaluate(() => global.gcGate.done)).toBe(2);
    await page.waitForTimeout(500);
    await expect(page.locator('#vault-pw-current')).toHaveValue('erstes');
    await expect(page.locator('#vault-newrk-pw')).toHaveValue(MASTER);
    await expect(page.locator('#vault-newrk-pw')).toBeFocused();
    // the part above is drawn again when something is chosen there
    await page.locator('#vault-autolock button[aria-checked="false"]').first().click();
    await expect(page.locator('#vault-autolock button').first()).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('#vault-newrk-pw')).toHaveValue(MASTER);
    // locked: both are emptied, also in the page that was there
    const typed = [await page.locator('#vault-pw-current').elementHandle(), await page.locator('#vault-newrk-pw').elementHandle()];
    await page.evaluate(() => window.gatecontrol.vault.lock());
    await expect(page.locator('#vault-unlock-pw')).toBeVisible();
    for (const h of typed) expect(await h.evaluate((n) => n.value)).toBe('');
    await page.locator('#vault-unlock-pw').fill(MASTER);
    await page.locator('#vault-unlock').click();
    await expect(page.locator('#vault-lock')).toBeVisible();
    await expect(page.locator('#vault-pw-current')).toHaveValue('');
    await expect(page.locator('#vault-newrk-pw')).toHaveValue('');
    await page.locator('#vault-newrk-pw').fill(MASTER);
    await page.locator('#vault-newrk').click();
    await expect(page.locator('#vault-recovery-key span')).toHaveCount(14);
  });

  test('the unlock page: what is typed stays when the answer about Windows Hello comes', async ({ launchApp, mock }) => {
    mock.setVault();
    const { app, page } = await launchApp();
    await setupWithApiKey(page, mock);
    await setupVault(page);
    await page.locator('#vault-lock').click();
    await page.locator('#vault-unlock-pw').fill(MASTER);
    const old = await page.locator('#vault-unlock-pw').elementHandle();
    const st = await page.evaluate(() => window.gatecontrol.vault.status());
    await app.evaluate(({ BrowserWindow }, state) => {
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('vault:state', state);
    }, { ...(st.status || st), hello: true, helloAvailable: false, helloReason: 'not_set_up' });
    await expect.poll(() => old.evaluate((n) => n.isConnected)).toBe(false);
    await expect(page.locator('#vault-unlock-pw')).toHaveValue(MASTER);
    await expect(page.locator('#vault-unlock-pw')).toBeFocused();
    expect(await old.evaluate((n) => n.value)).toBe('');
  });

  test('after a recovery: the new password and recovery key count once the key is kept; a lock before that leaves the old ones', async ({ launchApp, mock }) => {
    const v = mock.setVault();
    const { page } = await launchApp();
    await setupWithApiKey(page, mock);
    const rk = await setupVault(page);
    const before = JSON.stringify(v.srv.accounts.get(3));
    const recover = async () => {
      await page.locator('#vault-forgot').click();
      await page.locator('#vault-recover-key').fill(rk);
      await page.locator('#vault-recover-next').click();
      const pw = page.locator('.vt-gate-card input[type="password"]');
      await expect(pw.first()).toBeVisible();
      for (let i = 0; i < await pw.count(); i++) await pw.nth(i).fill('Leuchtturm-Mond-Fahrrad-92');
      await page.locator('#vault-newpw-next').click();
      await expect(page.locator('#vault-recovery-key span')).toHaveCount(14);
    };
    await page.locator('#vault-lock').click();
    await recover();
    await shots(page, 'vault-nach-wiederherstellung');
    expect(JSON.stringify(v.srv.accounts.get(3))).toBe(before);
    await page.evaluate(() => window.gatecontrol.vault.lock());
    await expect(page.locator('#page-vault .vt-err')).not.toBeEmpty();
    expect(JSON.stringify(v.srv.accounts.get(3))).toBe(before);
    await recover();
    const next = (await page.locator('#vault-recovery-key span').allTextContents()).join('-');
    // the answer is lost: the page with the key stays, and it is said that it is open which ones count
    const handle = v.handle;
    v.handle = (q, json) => (q.method === 'PUT' && /account$/.test(q.route) ? handle(q, () => json(502, { ok: false })) : handle(q, json));
    await page.locator('#vault-recovery-ok').check();
    await page.locator('#vault-recovery-next').click();
    await expect(page.locator('#vault-recovery-note')).toContainText(/ist offen|not clear/);
    await page.waitForTimeout(1500);
    await expect(page.locator('#vault-recovery-key span')).toHaveCount(14);
    await shots(page, 'vault-nach-wiederherstellung-offen');
    v.handle = handle;
    await page.locator('#vault-recovery-next').click();
    await expect(page.locator('#vault-list')).toBeVisible();
    await lib().ready;
    await vc().ready();
    vc().unlock(v.srv.accounts.get(3), 'Leuchtturm-Mond-Fahrrad-92');
    vc().unlockWithRecovery(v.srv.accounts.get(3), next);
  });
});
