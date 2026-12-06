'use strict';

const { test, expect } = require('./support/fixtures');
const { setupWithApiKey } = require('./support/ui');

// Vault tags (plugin gatecontrol-vault 1.7.0, core vault:tags / vault:retag / vault:import:preview): the chip bar under
// the vault chips (one tag or „Ohne Tag“, AND with the vault chip, the filter line, „Filter zurücksetzen“ lifts only
// the tag), chips in the rows and the detail, the tag field with suggestions („bank“ → „Bank“, „Neuer Tag“, Backspace),
// „Mehr“ › „Tags verwalten“ (rename onto an existing tag = merge, remove; the dialog's numbers from a dry run) and the
// import preview (KeePassXC groups as tags, the recycle bin, one more tag for all). The server is the core's in-memory
// Vault fake (support/vault-mock.js); it never sees a tag in plain text.

const MASTER = 'Sonnenblume-Kanu-Turm-47';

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

/** A second vault „Haushalt“ and entries with tags in both (through the page's API, as the form would). */
async function seed(page) {
  return page.evaluate(async () => {
    const v = window.gatecontrol.vault;
    const personal = (await v.vaults()).vaults[0].id;
    const shared = (await v.createVault('Haushalt')).vault.id;
    const login = (title, tags, extra) => ({ v: 1, type: 'login', title, urls: [], apps: [], fields: { username: 'nutzer01', password: 'x-Geheim-1' }, custom: [], ...(tags ? { tags } : {}), ...(extra || {}) });
    const items = [
      [personal, login('Online-Banking', ['Bank', 'Finanzen'], { fav: true })],
      [personal, login('NAS Verwaltung', ['Netzwerk'])],
      [personal, login('Router', ['Netzwerk', 'Haus', 'Technik'])],
      [personal, login('Forum', null)],
      [shared, login('Drucker', ['netzwerk'])],
      [shared, login('Streaming-Dienst', ['Streaming'])],
    ];
    for (const [vaultId, data] of items) await v.save({ vaultId, data });
    return { personal, shared };
  });
}

const entryByTitle = (page, title) => page.evaluate(async (tt) => {
  const v = window.gatecontrol.vault;
  const list = await v.entries();
  const e = list.entries.find((x) => x.title === tt);
  return e ? (await v.entry(e.id)).entry.data : null;
}, title);

test.describe('vault: tags', () => {
  test('chip bar, filter (AND with the vault), rows, detail, the tag field with suggestions', async ({ launchApp, mock }) => {
    const v = mock.setVault();
    const { page } = await launchApp();
    await setupWithApiKey(page, mock);
    await setupVault(page);
    await seed(page);
    // six entries, the favourite also in its section on top
    await expect(page.locator('#vault-list .vt-row')).toHaveCount(7);
    // the server only ever sees ciphertext
    expect(JSON.stringify([...v.srv.items.values()])).not.toContain('Netzwerk');

    // the bar: every tag with its count (one spelling for „Netzwerk“ / „netzwerk“), „Ohne Tag“, „Tags verwalten“
    const bar = page.locator('#vault-tagbar');
    await expect(bar).toBeVisible();
    await expect(bar.locator('.vt-tag[data-tag="Netzwerk"] .n')).toHaveText('3');
    await expect(bar.locator('.vt-tag[data-tag="netzwerk"]')).toHaveCount(0);
    await expect(bar.locator('.vt-tag.is-none .n')).toHaveText('1');
    await expect(page.locator('#vault-tags-manage')).toBeVisible();
    await expect(page.locator('#vault-filterline')).toBeHidden();
    // rows: up to two chips and „+n“
    const router = page.locator('#vault-list .vt-row', { hasText: 'Router' });
    await expect(router.locator('.vt-rtag')).toHaveText(['Haus', 'Netzwerk', '+1']);

    // one tag: no favourites section, the filter line
    await bar.locator('.vt-tag[data-tag="Netzwerk"]').click();
    await expect(page.locator('#vault-list .vt-row')).toHaveCount(3);
    await expect(page.locator('#vault-list .vt-list-sec')).toHaveCount(0);
    await expect(page.locator('#vault-filterline')).toBeVisible();
    await expect(page.locator('#vault-filterline')).toContainText(/3 (von|of) 6/);
    await expect(bar.locator('.vt-tag[data-tag="Netzwerk"]')).toHaveAttribute('aria-pressed', 'true');
    // AND with the vault chip: only „Haushalt“'s
    await page.locator('#page-vault .vt-chips button', { hasText: 'Haushalt' }).click();
    await expect(page.locator('#vault-list .vt-row')).toHaveCount(1);
    await expect(page.locator('#vault-list .vt-row')).toContainText('Drucker');
    await expect(page.locator('#vault-filterline')).toContainText('Haushalt');
    await expect(page.locator('#vault-filterline')).toContainText(/1 (von|of) 2/);
    // „Filter zurücksetzen“ lifts only the tag (the vault stays)
    await page.locator('#vault-filter-reset').click();
    await expect(page.locator('#vault-filterline')).toBeHidden();
    await expect(page.locator('#vault-list .vt-row')).toHaveCount(2);
    await page.locator('#page-vault .vt-chips button').first().click();
    await expect(page.locator('#vault-list .vt-row')).toHaveCount(7);
    // „Ohne Tag“
    await bar.locator('.vt-tag.is-none').click();
    await expect(page.locator('#vault-list .vt-row')).toHaveCount(1);
    await expect(page.locator('#vault-list .vt-row')).toContainText('Forum');
    await bar.locator('.vt-tag.is-none').click();
    await expect(page.locator('#vault-list .vt-row')).toHaveCount(7);
    // the search finds tags too
    await page.locator('#vault-search').fill('finanzen');
    await expect(page.locator('#vault-list .vt-row')).toHaveCount(1);
    await page.locator('#vault-search').fill('');

    // the detail: a row „Tags“; a chip filters the list
    await page.locator('#vault-list .vt-row', { hasText: 'Online-Banking' }).first().click();
    const tags = page.locator('#vault-detail-tags');
    await expect(tags.locator('.vt-tag')).toHaveText(['Bank', 'Finanzen']);
    await tags.locator('.vt-tag', { hasText: 'Finanzen' }).click();
    await expect(page.locator('#vault-list .vt-row')).toHaveCount(1);
    await expect(bar.locator('.vt-tag[data-tag="Finanzen"]')).toHaveAttribute('aria-pressed', 'true');
    await page.locator('#vault-filter-reset').click();

    // the tag field: suggestions from the target vault first, then other vaults, then „Neuer Tag“
    await page.locator('#vault-new').click();
    await page.locator('.vt-menu .vt-mi').first().click();   // login
    await page.locator('#vault-edit-title').fill('Versicherung Online');
    const input = page.locator('#vault-edit-tags');
    await input.fill('ne');
    const sugg = page.locator('#vault-tag-sugg');
    await expect(sugg).toBeVisible();
    await expect(sugg.locator('.vt-sugg-h')).toHaveCount(1);
    await expect(sugg.locator('[role="option"]').first()).toContainText('Netzwerk');
    await expect(sugg.locator('[role="option"].is-new')).toContainText('ne');
    await input.fill('stre');
    await expect(sugg.locator('.vt-sugg-h')).toHaveText(/anderen Tresoren|other vaults/i);
    await expect(sugg.locator('[role="option"]').first()).toContainText('Haushalt 1');
    // typed in another spelling: the existing one wins
    await input.fill('bank');
    await input.press('Enter');
    await expect(page.locator('#vault-edit-form .vt-tagchip')).toHaveText(['Bank']);
    // comma takes the text, Backspace on the empty field removes the last chip
    await input.pressSequentially('Versicherung,');
    await input.pressSequentially('weg,');
    await expect(page.locator('#vault-edit-form .vt-tagchip')).toHaveText(['Bank', 'Versicherung', 'weg']);
    await input.press('Backspace');
    await expect(page.locator('#vault-edit-form .vt-tagchip')).toHaveText(['Bank', 'Versicherung']);
    // typed, not taken yet: saving takes it; Enter in the field never submits the form
    await input.fill('#Neu');
    await page.locator('#vault-edit-save').click();
    await expect(page.locator('#vault-detail-tags .vt-tag')).toHaveText(['Bank', 'Neu', 'Versicherung']);
    expect((await entryByTitle(page, 'Versicherung Online')).tags).toEqual(['Bank', 'Neu', 'Versicherung']);
    // an entry without tags gets no key
    expect('tags' in (await entryByTitle(page, 'Forum'))).toBe(false);
  });

  test('„Tags verwalten“: rename onto an existing tag (merge), remove; the dialog names the numbers', async ({ launchApp, mock }) => {
    mock.setVault();
    const { page } = await launchApp();
    await setupWithApiKey(page, mock);
    await setupVault(page);
    await seed(page);
    await expect(page.locator('#vault-list .vt-row')).toHaveCount(7);

    await page.locator('#vault-more').click();
    await page.locator('#vault-menu-tags').click();
    const table = page.locator('#vault-tags-table');
    await expect(table).toBeVisible();
    await expect(table.locator('tbody tr')).toHaveCount(6);
    const netz = table.locator('tr[data-tag="Netzwerk"]');
    await expect(netz.locator('td').nth(1)).toHaveText('3');
    await expect(netz.locator('.vt-tt-where')).toContainText('Haushalt 1');
    await expect(page.locator('#vault-tags-untagged')).toBeVisible();

    // rename „Netzwerk“ → „haus“: „Haus“ exists, merged (Router keeps one)
    await netz.locator('[data-act="rename"]').click();
    const info = page.locator('#vault-retag-info');
    await expect(info).toContainText(/3/);
    await expect(page.locator('#vault-retag-scope button')).toHaveCount(3);   // all, Persönlich, Haushalt
    await expect(page.locator('#vault-retag-go')).toBeDisabled();             // the same name
    await page.locator('#vault-retag-name').fill('haus');
    await expect(page.locator('#vault-retag-merge')).toContainText('Haus');
    await expect(page.locator('#vault-retag-go')).toBeEnabled();
    // only „Haushalt“: one entry
    await page.locator('#vault-retag-scope [data-scope]').nth(2).click();
    await expect(info).toContainText(/1 (Eintrag|entry)/);
    await page.locator('#vault-retag-scope [data-scope="all"]').click();
    await expect(info).toContainText(/3 (Einträge|entries)/);
    await page.locator('#vault-retag-go').click();
    await expect(page.locator('.vt-dialog')).toHaveCount(0);
    await expect(table.locator('tr[data-tag="Netzwerk"]')).toHaveCount(0);
    await expect(table.locator('tr[data-tag="Haus"] td').nth(1)).toHaveText('3');
    expect((await entryByTitle(page, 'Router')).tags).toEqual(['Haus', 'Technik']);
    expect((await entryByTitle(page, 'Drucker')).tags).toEqual(['Haus']);

    // remove „Streaming“: the entry stays, its key goes
    await table.locator('tr[data-tag="Streaming"] [data-act="remove"]').click();
    await expect(page.locator('#vault-retag-go')).toHaveText(/1/);
    await page.locator('#vault-retag-go').click();
    await expect(table.locator('tr[data-tag="Streaming"]')).toHaveCount(0);
    const streaming = await entryByTitle(page, 'Streaming-Dienst');
    expect(streaming.title).toBe('Streaming-Dienst');
    expect('tags' in streaming).toBe(false);

    // „Anzeigen“: the list filtered by the tag in all vaults
    await table.locator('tr[data-tag="Haus"] [data-act="show"]').click();
    await expect(page.locator('#vault-list .vt-row')).toHaveCount(3);
    await expect(page.locator('#vault-tagbar .vt-tag[data-tag="Haus"]')).toHaveAttribute('aria-pressed', 'true');
  });

  test('import preview: KeePassXC groups as tags, the recycle bin, one more tag for all', async ({ launchApp, mock }) => {
    mock.setVault();
    const { page } = await launchApp();
    await setupWithApiKey(page, mock);
    await setupVault(page);

    const csv = [
      '"Group","Title","Username","Password","URL","Notes"',
      '"Root/Finanzen","Bank-Login","nutzer01","pw-1","https://bank.example.test",""',
      '"Root/Privat/Hobby","Forum","nutzer01","pw-2","https://forum.example.test",""',
      '"Root","Paketdienst","nutzer01","pw-3","https://paket.example.test",""',
      '"Root/Recycle Bin/Finanzen","Altes Konto","nutzer01","pw-4","https://alt.example.test",""',
    ].join('\r\n');
    await page.locator('#vault-more').click();
    await page.locator('#vault-menu-import').click();
    await page.locator('#vault-import-file').setInputFiles({ name: 'keepassxc.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
    const take = page.locator('#vault-import-tags');
    await expect(take).toBeChecked();
    await expect(page.locator('#vault-import-tagbox')).toContainText(/Gruppen als Tags|groups as tags/);
    await expect(page.locator('#vault-import-taglist .vt-rtag')).toHaveText(['Finanzen · 1', 'Privat/Hobby · 1']);
    const bin = page.locator('#vault-import-recycled');
    await expect(bin).not.toBeChecked();
    await expect(page.locator('#vault-import-save')).toContainText('3');
    const rows = page.locator('#vault-import-preview tbody tr');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(1).locator('.vt-rtag')).toHaveText(['Privat/Hobby']);

    // the recycle bin too: its rest of the path is the tag
    await bin.check();
    await expect(page.locator('#vault-import-save')).toContainText('4');
    await expect(page.locator('#vault-import-taglist .vt-rtag')).toHaveText(['Finanzen · 2', 'Privat/Hobby · 1']);
    // one more tag for all („Vorschlag“), groups off
    await page.locator('#vault-import-extra-suggest').click();
    await expect(page.locator('#vault-import-extra')).toHaveValue(/^Import \d\d[./]\d\d[./]\d{4}$/);
    const extra = await page.locator('#vault-import-extra').inputValue();
    await take.uncheck();
    await expect(page.locator('#vault-import-taglist')).toHaveCount(0);
    await expect(rows.first().locator('.vt-rtag')).toHaveText([extra]);
    await take.check();
    await expect(rows.first().locator('.vt-rtag')).toHaveText(['Finanzen', extra]);
    // typing keeps the field's focus while the preview follows
    await page.locator('#vault-import-extra').fill('');
    await page.locator('#vault-import-extra').pressSequentially('Umzug');
    await expect(page.locator('#vault-import-extra')).toBeFocused();
    await expect(rows.first().locator('.vt-rtag')).toHaveText(['Finanzen', 'Umzug']);

    await page.locator('#vault-import-save').click();
    await expect(page.locator('#vault-list .vt-row')).toHaveCount(4);
    expect((await entryByTitle(page, 'Forum')).tags).toEqual(['Privat/Hobby', 'Umzug']);
    expect((await entryByTitle(page, 'Paketdienst')).tags).toEqual(['Umzug']);
    expect((await entryByTitle(page, 'Altes Konto')).tags).toEqual(['Finanzen', 'Umzug']);
    await expect(page.locator('#vault-tagbar .vt-tag[data-tag="Umzug"] .n')).toHaveText('4');
  });

  test('„Tags verwalten“ without tags: the hint and „Importieren …“; no bar in the list', async ({ launchApp, mock }) => {
    mock.setVault();
    const { page } = await launchApp();
    await setupWithApiKey(page, mock);
    await setupVault(page);
    await page.evaluate(async () => {
      const v = window.gatecontrol.vault;
      const vaultId = (await v.vaults()).vaults[0].id;
      await v.save({ vaultId, data: { v: 1, type: 'note', title: 'Notiz', notes: 'x', urls: [], apps: [], fields: {}, custom: [] } });
    });
    await expect(page.locator('#vault-list .vt-row')).toHaveCount(1);
    await expect(page.locator('#vault-tagbar')).toBeHidden();
    await page.locator('#vault-more').click();
    await page.locator('#vault-menu-tags').click();
    await expect(page.locator('#vault-tags-empty')).toBeVisible();
    await page.locator('#vault-tags-import').click();
    await expect(page.locator('#vault-import')).toBeVisible();
  });
});
