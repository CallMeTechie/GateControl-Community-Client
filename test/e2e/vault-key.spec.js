'use strict';

const fs = require('fs');
const path = require('path');
const { test, expect } = require('./support/fixtures');
const { setupWithApiKey } = require('./support/ui');

// A new key of a vault (vault-key-view.js): the bar and „Neuer Schlüssel für …“ (nothing ticked beforehand, nothing saved
// with the key before it was accepted, „Niemand war es“ stays), and the members' safety numbers before a key change.
// GC_E2E_SHOTS=<folder>: screenshots of the real pages, light and dark.

const MASTER = 'Sonnenblume-Kanu-Turm-47';
const SHOTS = process.env.GC_E2E_SHOTS || null;

function core(...p) {
  const root = path.join(__dirname, '..', '..');
  let dir;
  try { dir = path.dirname(require.resolve('@gatecontrol/client-core/package.json', { paths: [root] })); } catch { dir = path.join(root, '..', 'gatecontrol-client-core'); }
  return require(path.join(dir, 'src', ...p));
}

async function shots(page, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const theme of ['light', 'dark']) {
    await page.evaluate((th) => { if (th === 'light') document.documentElement.setAttribute('data-theme', 'light'); else document.documentElement.removeAttribute('data-theme'); }, theme);
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(SHOTS, `${name}-${theme}.png`) });
  }
}

async function familyVault(page) {
  await expect.poll(() => page.evaluate(() => window.gatecontrol.vault.status().then((s) => s.account))).toBe('none');
  await page.locator('#nav-vault').click();
  await page.locator('#vault-setup-start').click();
  await page.locator('#vault-pw-new').fill(MASTER);
  await page.locator('#vault-pw-repeat').fill(MASTER);
  await page.locator('#vault-setup-next').click();
  await page.locator('#vault-recovery-ok').check();
  await page.locator('#vault-recovery-next').click();
  await page.locator('#vault-setup-finish').click();
  await expect(page.locator('#vault-list')).toBeVisible();
  const id = await page.evaluate(async () => {
    const v = window.gatecontrol.vault;
    const r = await v.createVault('Familie');
    await v.save({ vaultId: r.vault.id, data: { type: 'note', title: 'Router', notes: 'im Flur' } });
    await v.sync();
    return r.vault.id;
  });
  return id;
}

const dialog = (page) => page.locator('.vt-dialog');
const act = (page, id) => dialog(page).locator('.vt-dlg-actions .btn').nth(id);

test.describe('a new key of a vault', () => {
  test('Vault: a key this PC cannot place — asked, „Niemand war es“ stays, nothing saved with it before it is accepted', async ({ launchApp, mock }) => {
    const vc = core('utils', 'vault-crypto.js');
    await vc.ready();
    const { srv } = mock.setVault();
    const { page } = await launchApp();
    await setupWithApiKey(page, mock);
    await page.evaluate(() => window.gatecontrol.locale.set('de'));
    const id = await familyVault(page);
    const key = vc.newVaultKey();
    const v = srv.vaults.get(id);
    v.members.get(3).pendingKey = vc.sealKey(key, srv.accounts.get(3).publicKey);
    v.pendingKeyRev = 2;
    srv.seq++;
    await page.evaluate(() => window.gatecontrol.vault.sync());
    const bar = page.locator('#page-vault .vk-bar');
    await expect(bar).toHaveAttribute('data-check', 'key');
    await expect(bar).toContainText('Familie');
    // a change waits on this PC
    await page.evaluate((vid) => window.gatecontrol.vault.save({ vaultId: vid, data: { type: 'note', title: 'Neu', notes: 'wartet' } }), id);
    await page.evaluate(() => window.gatecontrol.vault.sync());
    expect([...srv.items.values()].filter((i) => i.vaultId === id)).toHaveLength(1);
    await bar.locator('button').click();
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page).locator('input[type="checkbox"]')).not.toBeChecked();
    await expect(act(page, 2)).toBeDisabled();
    await shots(page, 'vault-frage');
    await act(page, 0).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(bar).toHaveAttribute('data-check', 'denied');
    await shots(page, 'vault-niemand');
    expect([...srv.items.values()].filter((i) => i.vaultId === id)).toHaveLength(1);
    // somebody remembers after all
    await bar.locator('button').click();
    await expect(dialog(page).locator('.btn-danger')).toHaveCount(0);
    await expect(act(page, 1)).toBeDisabled();
    await dialog(page).locator('input[type="checkbox"]').check();
    await act(page, 1).click();
    await expect(bar).toHaveCount(0);
    await expect.poll(() => [...srv.items.values()].filter((i) => i.vaultId === id && i.keyRev === 2).length).toBe(2);
  });

  test('Vault: a backup from before a key change — asked once, a change waits until then', async ({ launchApp, mock }) => {
    const vc = core('utils', 'vault-crypto.js');
    await vc.ready();
    const { srv } = mock.setVault();
    const { page } = await launchApp();
    await setupWithApiKey(page, mock);
    await page.evaluate(() => window.gatecontrol.locale.set('de'));
    const id = await familyVault(page);
    const backup = structuredClone({ vaults: srv.vaults, items: srv.items });
    srv.vaults.get(id).needsRekey = true;
    srv.seq++;
    await expect.poll(async () => { await page.evaluate(() => window.gatecontrol.vault.sync()); return srv.vaults.get(id).keyRev; }).toBe(2);
    Object.assign(srv, structuredClone(backup));
    srv.seq += 1000;
    await page.evaluate(() => window.gatecontrol.vault.sync());
    const bar = page.locator('#page-vault .vk-bar');
    await expect(bar).toContainText('wieder einen früheren Schlüssel');
    await page.evaluate((vid) => window.gatecontrol.vault.save({ vaultId: vid, data: { type: 'note', title: 'Neu', notes: 'wartet' } }), id);
    await page.evaluate(() => window.gatecontrol.vault.sync());
    expect([...srv.items.values()].filter((i) => i.vaultId === id)).toHaveLength(1);
    await bar.locator('button').click();
    await expect(dialog(page)).toContainText('Sieh danach nach, wer Mitglied ist.');
    await expect(dialog(page).locator('input[type="checkbox"]')).not.toBeChecked();
    await expect(act(page, 2)).toBeDisabled();
    await shots(page, 'vault-frueher');
    await act(page, 0).click();
    await expect(bar).toContainText('niemand weiß warum');
    await shots(page, 'vault-frueher-niemand');
    await bar.locator('button').click();
    await dialog(page).locator('input[type="checkbox"]').check();
    await act(page, 1).click();
    await expect(bar).toHaveCount(0);
    await expect.poll(() => [...srv.items.values()].filter((i) => i.vaultId === id).length).toBe(2);
  });

  test('Vault: a key change only after the members were compared', async ({ launchApp, mock }) => {
    const vc = core('utils', 'vault-crypto.js');
    await vc.ready();
    const { srv } = mock.setVault();
    const { page } = await launchApp();
    await setupWithApiKey(page, mock);
    await page.evaluate(() => window.gatecontrol.locale.set('de'));
    const id = await familyVault(page);
    const v = srv.vaults.get(id);
    for (const uid of [2, 4]) {
      const { publicKey } = vc.createAccount('Anderes-Passwort-12', 'P', { m: 19456, t: 2 }).keys;
      srv.accounts.set(uid, { ...srv.accounts.get(3), publicKey: vc.b64(publicKey) });
      v.members.set(uid, { role: 'write', sealedKey: vc.sealKey(vc.newVaultKey(), publicKey), pendingKey: null });
    }
    v.needsRekey = true;
    srv.seq++;
    await page.evaluate(() => window.gatecontrol.vault.sync());
    const bar = page.locator('#page-vault .vk-bar');
    await expect(bar).toHaveAttribute('data-check', 'members');
    expect(v.keyRev).toBe(1);
    await bar.locator('button').click();
    const boxes = dialog(page).locator('input[type="checkbox"]');
    await expect(boxes).toHaveCount(2);
    for (const i of [0, 1]) await expect(boxes.nth(i)).not.toBeChecked();
    await shots(page, 'vault-mitglieder');
    await boxes.nth(0).check();
    await expect(act(page, 1)).toBeDisabled();
    await boxes.nth(1).check();
    await act(page, 1).click();
    await expect(bar).toHaveCount(0);
    await expect.poll(() => [v.keyRev, v.needsRekey]).toEqual([2, false]);
  });

  test('Vault: a vault missing on the server stays here, then goes into a new one; the copy of another only after a box', async ({ launchApp, mock }) => {
    const { srv } = mock.setVault();
    srv.ended = new Map(); // (plugin 1.8.2: the server says which vaults ended — not these)
    const { page } = await launchApp();
    await setupWithApiKey(page, mock);
    await page.evaluate(() => window.gatecontrol.locale.set('de'));
    const id = await familyVault(page);
    const second = await page.evaluate(async () => {
      const v = window.gatecontrol.vault;
      const r = await v.createVault('Werkstatt');
      await v.save({ vaultId: r.vault.id, data: { type: 'note', title: 'Bohrer', notes: 'Regal' } });
      await v.sync();
      return r.vault.id;
    });
    for (const x of [id, second]) { srv.vaults.delete(x); for (const [k, i] of srv.items) if (i.vaultId === x) srv.items.delete(k); }
    srv.seq++;
    await page.evaluate(() => window.gatecontrol.vault.sync());
    const bar = (name) => page.locator('#page-vault .vk-bar[data-lost]').filter({ hasText: name });
    await expect(bar('Familie')).toHaveAttribute('data-lost', 'missing');
    await expect(page.locator('#vault-list')).toContainText('Router');
    await bar('Familie').locator('button').click();
    await expect(dialog(page)).toContainText('1 Eintrag');
    await shots(page, 'vault-fehlt');
    await act(page, 2).click();
    await expect(bar('Familie')).toHaveCount(0);
    await expect.poll(() => [...srv.vaults.values()].filter((v) => v.kind === 'shared').length).toBe(1);
    await expect.poll(() => srv.items.size).toBe(1);
    await expect(page.locator('#vault-list')).toContainText('Router');
    await bar('Werkstatt').locator('button').click();
    await act(page, 0).click();
    await expect(dialog(page).locator('input[type="checkbox"]')).not.toBeChecked();
    await expect(act(page, 1)).toBeDisabled();
    await shots(page, 'vault-fehlt-entfernen');
    await dialog(page).locator('input[type="checkbox"]').check();
    await act(page, 1).click();
    await expect(bar('Werkstatt')).toHaveCount(0);
    await expect(page.locator('#vault-list')).not.toContainText('Bohrer');
  });

  test('Vault: writing not allowed any more: the change is a copy in the own vault, the hint names it', async ({ launchApp, mock }) => {
    const { srv } = mock.setVault();
    const { page } = await launchApp();
    await setupWithApiKey(page, mock);
    await page.evaluate(() => window.gatecontrol.locale.set('de'));
    const id = await familyVault(page);
    for (const m of srv.vaults.get(id).members.values()) m.role = 'read';
    await page.evaluate(async (vaultId) => {
      const v = window.gatecontrol.vault;
      await v.save({ vaultId, data: { type: 'note', title: 'Gartentor', notes: 'links' } });
      await v.sync();
      await v.sync();
    }, id);
    const hint = page.locator('#page-vault .vt-banner', { hasText: 'darfst du nicht mehr schreiben' });
    await expect(hint).toHaveCount(1);
    await expect(hint).toContainText('In „Familie“ darfst du nicht mehr schreiben. Deine Änderung liegt als Kopie „(Konflikt)“ im Tresor „Persönlich“.');
    await expect(page.locator('#vault-list')).toContainText('Gartentor (Konflikt)');
    await shots(page, 'vault-kopie-hinweis');
  });

  test('Vault: changed elsewhere while the form was open — merged, or the person decides', async ({ launchApp, mock }) => {
    const { srv } = mock.setVault();
    const { page } = await launchApp();
    await setupWithApiKey(page, mock);
    await page.evaluate(() => window.gatecontrol.locale.set('de'));
    const vaultId = await familyVault(page);
    const id = await page.evaluate(async (v) => {
      const api = window.gatecontrol.vault;
      const r = await api.save({ vaultId: v, data: { type: 'login', title: 'Speicher', fields: { username: 'admin', password: 'Alt-123456' } } });
      await api.sync();
      return r.id;
    }, vaultId);
    srv.vaults.get(vaultId).members.set(2, { role: 'write', sealedKey: srv.vaults.get(vaultId).members.get(3).sealedKey, pendingKey: null });
    // somebody else's save: through the same app, then under the other person's name
    const elsewhere = async (fields) => {
      await page.evaluate(async ({ id, vaultId, fields }) => {
        const api = window.gatecontrol.vault;
        const { entry } = await api.entry(id);
        await api.save({ id, vaultId, data: { ...entry.data, fields: { ...entry.data.fields, ...fields } } });
        await api.sync();
      }, { id, vaultId, fields });
      const it = srv.items.get(id);
      Object.assign(it, { updatedBy: 2, device: 'laptop', seq: ++srv.seq });
      await page.evaluate(() => window.gatecontrol.vault.sync());
    };
    const edit = async () => {
      await page.locator('#vault-list').getByText('Speicher').first().click();
      await page.locator('#vault-edit').click();
      await expect(page.locator('#vault-edit-form')).toBeVisible();
    };
    const held = () => page.evaluate((i) => window.gatecontrol.vault.entry(i).then((r) => [r.entry.data.title, r.entry.data.fields.password]), id);

    await edit();
    await elsewhere({ password: 'Von-Anna-1' });
    await page.locator('#vault-edit-title').fill('Speicher oben');
    await page.locator('#vault-edit-save').click();
    await expect(page.locator('.toast, .vt-toast', { hasText: 'Inzwischen geändert und mit drin: Passwort.' })).toBeVisible();
    await expect.poll(held).toEqual(['Speicher oben', 'Von-Anna-1']);

    await edit();
    await elsewhere({ password: 'Von-Anna-2' });
    await page.locator('#vault-edit-password').fill('Von-Marc-2');
    await page.locator('#vault-edit-save').click();
    const ask = page.locator('#vault-changed');
    await expect(ask).toContainText('hat diesen Eintrag geändert, während du ihn bearbeitet hast.');
    await expect(ask).not.toContainText('Von-Anna-2');
    await expect.poll(held).toEqual(['Speicher oben', 'Von-Anna-2']);
    await shots(page, 'vault-geaendert');
    await ask.locator('#vault-changed-show').click();
    await expect(ask).toContainText('Von-Anna-2');
    await expect(ask).toContainText('Von-Marc-2');
    await act(page, 0).click();
    await expect(page.locator('#vault-edit-password')).toHaveValue('Von-Marc-2');
    await page.locator('#vault-edit-save').click();
    await act(page, 2).click();
    await expect(page.locator('#vault-list')).toContainText('Speicher oben (Konflikt)');
    await expect.poll(held).toEqual(['Speicher oben', 'Von-Anna-2']);
  });

  test('Vault: the server has no account any more: the copy stays and is set up again', async ({ launchApp, mock }) => {
    const { srv } = mock.setVault();
    const { page } = await launchApp();
    await setupWithApiKey(page, mock);
    await page.evaluate(() => window.gatecontrol.locale.set('de'));
    await familyVault(page);
    await page.evaluate(async () => {
      const v = window.gatecontrol.vault;
      const p = (await v.vaults()).vaults.find((x) => x.personal);
      await v.save({ vaultId: p.id, data: { type: 'note', title: 'Eigenes', notes: 'geheim' } });
      await v.sync();
    });
    // gone, and there again while the question about the copy is open: the dialog closes, the copy stays
    const acc = new Map(srv.accounts);
    srv.accounts.clear();
    await page.evaluate(() => window.gatecontrol.vault.sync());
    const bar = page.locator('#page-vault .vk-bar[data-gone]');
    await bar.locator('button').click();
    await act(page, 0).click();
    await expect(dialog(page)).toContainText('Kopie auf diesem PC entfernen');
    for (const [k, v] of acc) srv.accounts.set(k, v);
    await page.evaluate(() => window.gatecontrol.vault.sync());
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.locator('.vt-toast', { hasText: 'wieder auf dem Server' })).toBeVisible();
    await expect(bar).toHaveCount(0);
    await expect(page.locator('#vault-list')).toContainText('Eigenes');
    srv.accounts.clear(); srv.vaults.clear(); srv.items.clear();
    await page.evaluate(() => window.gatecontrol.vault.sync());
    await expect(bar).toHaveAttribute('data-gone', 'none');
    await expect(page.locator('#vault-list')).toContainText('Eigenes');
    // locked and opened again with the same password
    await page.evaluate(() => window.gatecontrol.vault.lock());
    await page.evaluate((pw) => window.gatecontrol.vault.unlock(pw), MASTER);
    await expect(page.locator('#vault-list')).toContainText('Eigenes');
    await bar.locator('button').click();
    await expect(act(page, 2)).toBeDisabled();
    await dialog(page).locator('input[type="password"]').fill(MASTER);
    await shots(page, 'vault-konto-fehlt');
    // Enter twice: one request
    const asked = () => srv.calls.filter((c) => c.method === 'POST' && /account$/.test(c.path)).length;
    const before = asked();
    await dialog(page).locator('input[type="password"]').evaluate((n) => { for (let i = 0; i < 2; i++) n.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    await expect(bar).toHaveCount(0);
    expect(asked() - before).toBe(1);
    expect(srv.accounts.has(3)).toBe(true);
    await expect.poll(() => srv.items.size).toBe(1);
    await expect(page.locator('#page-vault .vk-bar[data-lost]')).toHaveCount(1);
  });

  test('Vault: another account on the server: the entries saved encrypted, read into the new one', async ({ launchApp, mock }, testInfo) => {
    const vc = core('utils', 'vault-crypto.js');
    await vc.ready();
    const { srv } = mock.setVault();
    const { app, page } = await launchApp();
    await setupWithApiKey(page, mock);
    await page.evaluate(() => window.gatecontrol.locale.set('de'));
    await familyVault(page);
    const NEW = 'Ganz-anderes-Passwort-9';
    const made = vc.createAccount(NEW, 'Persönlich', { m: 19456, t: 2 });
    srv.accounts.clear(); srv.vaults.clear(); srv.items.clear();
    await srv.transport(3, 'x')._call('POST', '/api/v1/client/plugins/gatecontrol-vault/api/account', { body: made.body });
    await page.evaluate(() => window.gatecontrol.vault.sync());
    const bar = page.locator('#page-vault .vk-bar[data-gone="other"]');
    await expect(bar).toBeVisible();
    await bar.locator('button').click();
    await shots(page, 'vault-anderes-konto');
    await act(page, 2).click();
    await expect(act(page, 1)).toBeDisabled();
    const file = testInfo.outputPath('sicherung.gcvault');
    await app.evaluate(({ dialog: d }, f) => { d.showSaveDialog = async () => ({ canceled: false, filePath: f }); }, file);
    await dialog(page).locator('input[type="password"]').fill('falsch');
    await act(page, 1).click();
    await expect(dialog(page).locator('.vt-err')).not.toBeEmpty();
    await dialog(page).locator('input[type="password"]').fill(MASTER);
    await shots(page, 'vault-sichern');
    await act(page, 1).click();
    await expect.poll(() => fs.existsSync(file)).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).not.toMatch(/Router|im Flur/);
    // back in the first dialog: now the copy goes, after its own box
    await expect(act(page, 0)).toHaveText('Kopie entfernen');
    await act(page, 0).click();
    await expect(act(page, 1)).toBeDisabled();
    await dialog(page).locator('input[type="checkbox"]').check();
    await act(page, 1).click();
    await expect.poll(() => page.evaluate(() => window.gatecontrol.vault.status().then((s) => [s.unlocked, s.gone]))).toEqual([false, null]);
    await page.evaluate((pw) => window.gatecontrol.vault.unlock(pw), NEW);
    await expect(page.locator('#vault-list')).toBeVisible();
    await page.locator('#vault-more').click();
    await page.locator('.vt-menu button', { hasText: 'Importieren' }).click();
    await page.locator('#vault-import-file').setInputFiles(file);
    await page.locator('#vault-import-password').fill(MASTER);
    await page.locator('#vault-import-open').click();
    await expect(page.locator('#vault-import-preview')).toContainText('Router');
  });
});
