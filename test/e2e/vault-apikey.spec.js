'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, expect } = require('./support/fixtures');
const { setupWithApiKey } = require('./support/ui');

// Vault entry type „API-Key / Secret“ (core client-core: type apikey): „Neu“ › template, a pasted token recognised in
// main (Dienst and template filled), environment, scopes, expiry with reminder, the detail with its copy actions
// (secret, environment variables), Enter in the quick search; the expiry reminder after the unlock (banner, filter
// „Läuft bald ab“, notice, „Schlüssel erneuert?“, „Erinnerung ausschalten“); a note turned into API keys; an entry of a
// later version shown read-only with every field masked. The server is the core's in-memory Vault fake
// (support/vault-mock.js). No real key: every key-shaped value is built at run time from random characters.

const MASTER = 'Sonnenblume-Kanu-Turm-47';
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const rnd = (n) => Array.from({ length: n }, () => ALNUM[crypto.randomInt(ALNUM.length)]).join('');
const ghToken = () => ['gh', 'p_', rnd(36)].join('');
const pad = (n) => String(n).padStart(2, '0');
/** The local day in n days as ISO. */
function dayIn(n) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

async function setupVault(page) {
  await expect.poll(() => page.evaluate(() => window.gatecontrol.vault.status().then((s) => s.account))).toBe('none');
  await page.locator('#nav-vault').click();
  await expect(page.locator('#page-vault')).toHaveClass(/active/);
  await page.locator('#vault-setup-start').click();
  await page.locator('#vault-pw-new').fill(MASTER);
  await page.locator('#vault-pw-repeat').fill(MASTER);
  await page.locator('#vault-setup-next').click();
  await page.locator('#vault-recovery-ok').check();
  await page.locator('#vault-recovery-next').click();
  await page.locator('#vault-setup-finish').click();
  await expect(page.locator('#vault-list')).toBeVisible();
}

/** Saves entries through the page's API (as the form would) → their ids. */
async function save(page, list) {
  return page.evaluate(async (items) => {
    const v = window.gatecontrol.vault;
    const vaultId = (await v.vaults()).vaults[0].id;
    const ids = [];
    for (const data of items) ids.push((await v.save({ vaultId, data })).id);
    return ids;
  }, list);
}

const clip = (app) => app.evaluate(({ clipboard }) => clipboard.readText());

test.describe('vault: API keys', () => {
  test('„Neu“ › template, recognised token, detail and copies, Enter in the quick search', async ({ launchApp, mock }) => {
    const v = mock.setVault();
    const { app, page } = await launchApp();
    await setupWithApiKey(page, mock);
    await setupVault(page);

    await page.locator('#vault-new').click();
    await page.locator('#vault-new-apikey').click();
    await expect(page.locator('#vault-templates .vt-row')).toHaveCount(6);
    await page.locator('#vault-templates [data-preset="generic"]').click();
    await expect(page.locator('#vault-edit-preset [data-preset="generic"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#vault-edit-created')).toHaveValue(dayIn(0));
    await page.locator('#vault-edit-title').fill('GitHub Token Build');
    // a pasted GitHub token: „Dienst“ and the template are filled in (recognised in main only)
    const token = ghToken();
    await page.locator('#vault-edit-secret').fill(token);
    await expect(page.locator('#vault-edit-service')).toHaveValue('GitHub');
    await expect(page.locator('#vault-edit-preset [data-preset="github-token"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#vault-edit-secret-hint')).toBeVisible();
    await expect(page.locator('#vault-edit-secret')).toHaveValue(token);
    await page.locator('#vault-edit-environment').selectOption('production');
    await page.locator('#vault-edit-scopes').fill('repo, workflow');
    await page.locator('#vault-edit-envName').fill('GH_TOKEN');
    await page.locator('#vault-edit-quick [data-quick="d90"]').click();
    await expect(page.locator('#vault-edit-expires')).toHaveValue(dayIn(90));
    await expect(page.locator('#vault-edit-remind')).toHaveValue('14');
    await page.locator('#vault-edit-save').click();
    await expect(page.locator('#vault-detail-title')).toHaveText('GitHub Token Build');
    expect(JSON.stringify([...v.srv.items.values()])).not.toContain(token);

    // the list: key avatar, „Dienst · Umgebung“, never the secret
    const row = page.locator('#vault-list .vt-row').first();
    await expect(row.locator('.vt-av-key')).toHaveCount(1);
    await expect(row.locator('.vt-row-sub')).toHaveText(/^GitHub · (Produktion|Production)$/);
    await expect(page.locator('#page-vault')).not.toContainText(token);

    // the detail: masked secret, scopes as chips, the copy actions
    await expect(page.locator('#vault-detail .vt-secret[data-field="secret"]')).not.toContainText(token);
    await expect(page.locator('#vault-detail [data-field="scopes"] .chip')).toHaveCount(2);
    await expect(page.locator('#vault-expiry-note')).toHaveCount(0);
    await page.locator('#vault-copy-secret').click();
    await expect.poll(() => clip(app)).toBe(token);
    await page.locator('#vault-copy-env').click();
    await expect.poll(() => clip(app)).toBe(`GH_TOKEN=${token}`);
    // an API key is never offered for a login form
    expect((await page.evaluate(() => window.gatecontrol.vault.match({ domain: 'github.com' }))).entries).toEqual([]);

    // quick search: Enter copies the secret
    await app.evaluate(({ clipboard }) => clipboard.writeText(''));
    const quickOpened = app.waitForEvent('window');
    await app.evaluate(() => globalThis.__gcE2E.vaultQuick.show());
    const quick = await quickOpened;
    await quick.waitForLoadState('domcontentloaded');
    await quick.locator('#vq-input').fill('github token');
    await expect(quick.locator('.vq-hit')).toHaveCount(1);
    await quick.locator('#vq-input').press('Enter');
    await expect.poll(() => clip(app)).toBe(token);
  });

  test('expiry reminder after the unlock: banner, „Läuft bald ab“, „Schlüssel erneuert?“, „Erinnerung ausschalten“', async ({ launchApp, mock }) => {
    mock.setVault();
    const { app, page } = await launchApp();
    await setupWithApiKey(page, mock);
    await setupVault(page);
    const old = rnd(40);
    await save(page, [
      { v: 1, type: 'apikey', title: 'AWS Deploy-Benutzer', fields: { preset: 'aws', service: 'AWS', environment: 'production', keyId: ['AK', 'IA', rnd(16).toUpperCase()].join(''), secret: old, expires: dayIn(9), remind: '14' } },
      { v: 1, type: 'apikey', title: 'Wetterdienst API', fields: { service: 'Wetter-API', secret: rnd(32), expires: dayIn(-4) } },
      { v: 1, type: 'apikey', title: 'Zahlungsdienst', fields: { service: 'Zahlung', secret: rnd(32), expires: dayIn(200) } },
      { v: 1, type: 'login', title: 'E-Mail', fields: { username: 'nutzer01', password: rnd(16) } },
    ]);
    await expect(page.locator('#vault-list .vt-row')).toHaveCount(4);
    await expect(page.locator('#vault-expiry-banner')).toBeVisible();
    await expect(page.locator('#vault-list .vt-row-tag[data-tag="expiry"]')).toHaveCount(2);

    await page.locator('#vault-expiry-show').click();
    await expect(page.locator('#vault-filter-expiring')).toHaveAttribute('aria-pressed', 'true');
    const rows = page.locator('#vault-list .vt-row');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('Wetterdienst API');   // by date: the expired one first
    await expect(rows.nth(1)).toContainText('AWS Deploy-Benutzer');

    // expired: „Neuen Wert eintragen …“ — new value, 90 days, „Zuletzt rotiert“ today, the old value in the history
    await rows.nth(0).click();
    await expect(page.locator('#vault-expiry-note')).toHaveClass(/vt-note-err/);
    await page.locator('#vault-rotate').click();
    await expect(page.locator('#vault-rotate-dialog')).toBeVisible();
    const fresh = rnd(40);
    await page.locator('#vault-rotate-secret').fill(fresh);
    await expect(page.locator('#vault-rotate-hint')).toBeVisible();
    await expect(page.locator('#vault-rotate-expires')).toHaveValue(dayIn(90));
    await page.locator('#vault-rotate-dialog .vt-dlg-actions .btn-pri').click();
    await expect(page.locator('#vault-rotate-dialog')).toHaveCount(0);
    await expect(page.locator('#vault-detail [data-field="rotated"]')).toBeVisible();
    await expect(page.locator('#vault-expiry-note')).toHaveCount(0);
    await page.locator('#vault-copy-secret').click();
    await expect.poll(() => clip(app)).toBe(fresh);
    await expect(rows).toHaveCount(1);

    // due soon: „Als rotiert markieren …“ is offered; an expired key's reminder can be switched off
    await rows.nth(0).click();
    await expect(page.locator('#vault-expiry-note')).toHaveClass(/vt-note-warn/);
    await expect(page.locator('#vault-rotate')).toBeVisible();
    await expect(page.locator('#vault-remind-off')).toHaveCount(0);
    await save(page, [{ v: 1, type: 'apikey', title: 'Altlast', fields: { secret: rnd(20), expires: dayIn(-1) } }]);
    await expect(rows).toHaveCount(2);
    await rows.filter({ hasText: 'Altlast' }).click();
    await page.locator('#vault-remind-off').click();
    await expect(rows).toHaveCount(1);
    await expect(page.locator('#vault-expiry-note')).toHaveCount(0);
    await expect(page.locator('#vault-detail [data-field="expires"]')).toHaveClass(/is-crit/);
  });

  test('a note with keys becomes API keys; the recognised lines leave the note', async ({ launchApp, mock }) => {
    const v = mock.setVault();
    const { page } = await launchApp();
    await setupWithApiKey(page, mock);
    await setupVault(page);
    const gh = ghToken();
    const wx = `wx${rnd(30)}7`;
    await save(page, [{ v: 1, type: 'note', title: 'Server-Notizen', notes: `Build-Rechner\nGITHUB_TOKEN=${gh}\nWetter-API Key: ${wx}\nläuft ab 31.03.2027\nTelefon Support: +49 151 00000000` }]);
    await expect(page.locator('#vault-notes-banner')).toBeVisible();
    await page.locator('#vault-notes-check').click();
    await expect(page.locator('#vault-filter-notes')).toHaveAttribute('aria-pressed', 'true');
    await page.locator('#vault-list .vt-row').first().click();
    await expect(page.locator('#vault-notes-note')).toBeVisible();
    await page.locator('#vault-convert').click();
    const dlg = page.locator('#vault-convert-dialog');
    await expect(dlg.locator('.vt-prow')).toHaveCount(2);
    await expect(dlg).not.toContainText(gh);
    await expect(dlg).not.toContainText(wx);
    await expect(dlg.locator('[data-mode="replace"]')).toBeDisabled();
    await dlg.locator('.vt-prow').nth(1).locator('input.inp').nth(1).fill('Wetterdienst');
    await dlg.locator('.vt-dlg-actions .btn-pri').click();
    await expect(dlg).toHaveCount(0);
    // the note keeps the lines that were not keys; two API keys exist now
    await expect(page.locator('#vault-detail .vt-notes')).toHaveText('Build-Rechner\nTelefon Support: +49 151 00000000');
    await expect(page.locator('#vault-notes-banner')).toHaveCount(0);
    const list = await page.evaluate(() => window.gatecontrol.vault.entries());
    expect(list.entries.filter((e) => e.type === 'apikey').map((e) => [e.title, e.service]).sort()).toEqual([['GITHUB_TOKEN', 'GitHub'], ['Wetter-API Key', 'Wetterdienst']]);
    expect(JSON.stringify([...v.srv.items.values()])).not.toContain(gh);
  });

  test('an entry of a later version: read-only, every field masked, nothing lost', async ({ launchApp, mock }) => {
    const v = mock.setVault();
    const { page } = await launchApp();
    await setupWithApiKey(page, mock);
    await setupVault(page);

    // a second device of the same person writes an entry of a type this version does not know
    const coreDir = path.dirname(require.resolve('@gatecontrol/client-core/package.json', { paths: [path.join(__dirname, '..', '..')] }));
    const VaultService = require(path.join(coreDir, 'src', 'services', 'vault.js'));
    const vu = require(path.join(coreDir, 'src', 'utils', 'vault.js'));
    const vc = require(path.join(coreDir, 'src', 'utils', 'vault-crypto.js'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-e2e-vault-'));
    const log = { info() {}, warn() {}, debug() {}, error() {} };
    const other = new VaultService({ api: v.srv.transport(3, 'later'), dir, deviceName: 'later', log, timing: { recheckMs: 1e9, retryMinMs: 1e9, syncMs: 1e9 } });
    await other.check();
    await other.unlock({ password: MASTER });
    await other.sync();
    const pv = other._state.vaults.find((x) => x.kind === 'personal');
    const id = vc.newId();
    const warp = rnd(24);
    const blob = vc.encryptItemBytes(other._keysOf(pv).get(pv.keyRev)[0], { vaultId: pv.id, itemId: id, rev: 1 },
      new Uint8Array(Buffer.from(JSON.stringify({ v: 1, type: 'spaceship', title: 'Zukünftiger Eintrag', notes: 'Notiz bleibt lesbar', fields: { warp } }))));
    other._setState(vu.queueSave(other._state, { id, vaultId: pv.id, blob, keyRev: pv.keyRev, baseRev: 0 }));
    await other.sync();
    other.lock('test');
    fs.rmSync(dir, { recursive: true, force: true });

    await page.evaluate(() => window.gatecontrol.vault.sync());
    const row = page.locator('#vault-list .vt-row', { hasText: 'Zukünftiger Eintrag' });
    await expect(row).toBeVisible();
    await expect(row.locator('.vt-row-tag[data-tag="unknown"]')).toBeVisible();
    await expect(page.locator('#vault-unreadable-banner, .vt-banner-info', { hasText: /nicht öffnen|could not be opened/ })).toHaveCount(0);
    await row.click();
    await expect(page.locator('#vault-unknown-note')).toBeVisible();
    await expect(page.locator('#vault-detail-readonly')).toBeVisible();
    await expect(page.locator('#vault-edit')).toHaveCount(0);
    const field = page.locator('#vault-detail .vt-secret[data-field="warp"]');
    await expect(field).not.toContainText(warp);
    await field.locator('xpath=following-sibling::div//button').first().click();
    await expect(field).toHaveText(warp);
    await expect(page.locator('#vault-detail .vt-notes')).toHaveText('Notiz bleibt lesbar');
    // saving over it is refused in main
    const r = await page.evaluate((x) => window.gatecontrol.vault.vaults().then((vs) => window.gatecontrol.vault.save({ id: x, vaultId: vs.vaults[0].id, data: { v: 1, type: 'note', title: 'weg' } })), id);
    expect(r.code).toBe('read_only');
  });
});
