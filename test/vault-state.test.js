'use strict';

// View logic of the page "Vault" and its quick search (src/renderer/vault-state.js,
// no DOM): fields per type, list filter / sections / chips, quick search ranking
// and its keys (Enter, Strg+B / T / O, ↑ ↓, Esc), the edit draft ↔ entry JSON v1,
// header / footer texts, strength and master password rule, errors, emergency
// texts, import summary, push targets, Wi-Fi scan, 2FA from a QR code, Windows Hello, tags (plugin 1.7.0, checked
// against the shared @gatecontrol/client-core test/fixtures/tag-vectors.json); that the
// page loads the Vault scripts, that the views never use innerHTML, and that
// every vault.* key they use exists in both app locales.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const VS = require('../src/renderer/vault-state');

const ROOT = path.join(__dirname, '..');
const t = (key, p) => (p ? `${key}(${Object.entries(p).map(([k, v]) => `${k}=${v}`).join(',')})` : key);
const at = (y, mo, d, h, m) => new Date(y, mo - 1, d, h, m).getTime();
const NOW = at(2026, 10, 23, 9, 30);

const sum = (o = {}) => ({
  id: 'e'.repeat(20), vaultId: 'v'.repeat(20), rev: 1, type: 'login', title: 'GitHub', subtitle: 'marc', username: 'marc',
  urls: ['https://github.com'], host: 'github.com', fav: false, tags: [], hasPassword: true, hasTotp: false,
  trashed: false, updatedAt: null, device: null, pending: false, ...o,
});
const key = (k, mods = {}) => ({ key: k, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });

describe('quick search keys (Strg+Alt+P window)', () => {
  it('maps the keys of the mockup W2', () => {
    assert.equal(VS.quickKey(key('Enter')), 'password');
    assert.equal(VS.quickKey(key('b', { ctrlKey: true })), 'username');
    assert.equal(VS.quickKey(key('B', { ctrlKey: true })), 'username', 'caps lock');
    assert.equal(VS.quickKey(key('t', { ctrlKey: true })), 'totp');
    assert.equal(VS.quickKey(key('o', { ctrlKey: true })), 'url');
    assert.equal(VS.quickKey(key('Escape')), 'close');
    assert.equal(VS.quickKey(key('ArrowDown')), 'down');
    assert.equal(VS.quickKey(key('ArrowUp')), 'up');
    assert.equal(VS.quickKey(key('n', { ctrlKey: true })), 'down');
    assert.equal(VS.quickKey(key('p', { ctrlKey: true })), 'up');
  });

  it('leaves typing and other shortcuts alone', () => {
    assert.equal(VS.quickKey(key('b')), null, 'plain letters are search text');
    assert.equal(VS.quickKey(key('a', { ctrlKey: true })), null, 'select all');
    assert.equal(VS.quickKey(key('v', { ctrlKey: true })), null, 'paste');
    assert.equal(VS.quickKey(key('p', { ctrlKey: true, altKey: true })), null, 'the global shortcut itself / AltGr');
    assert.equal(VS.quickKey(key('Enter', { shiftKey: true })), null);
    assert.equal(VS.quickKey(key('Enter', { isComposing: true })), null, 'IME composition');
    assert.equal(VS.quickKey(null), null);
  });

  it('turns an action into a copy / open for the selected hit', () => {
    const login = sum({ hasTotp: true, urls: ['http://nas.local:5000', 'https://x'] });
    assert.deepEqual(VS.quickCommand('password', login), { kind: 'copy', field: 'password' });
    assert.deepEqual(VS.quickCommand('username', login), { kind: 'copy', field: 'username' });
    assert.deepEqual(VS.quickCommand('totp', login), { kind: 'copy', field: 'totp' });
    assert.deepEqual(VS.quickCommand('url', login), { kind: 'open', url: 'http://nas.local:5000' });
    const code = sum({ type: 'totp', hasPassword: false, hasTotp: true, username: '', urls: [] });
    assert.deepEqual(VS.quickCommand('password', code), { kind: 'copy', field: 'totp' }, 'Enter on a 2FA-only entry copies the code');
    assert.equal(VS.quickCommand('username', code), null);
    assert.equal(VS.quickCommand('url', code), null);
    assert.equal(VS.quickCommand('url', sum({ urls: ['javascript:alert(1)', 'ftp://x'] })), null, 'only http(s) opens');
    assert.deepEqual(VS.quickCommand('url', sum({ urls: ['javascript:alert(1)', 'github.com/login'] })), { kind: 'open', url: 'https://github.com/login' }, 'a bare host opens like on the page');
    const note = sum({ type: 'note', hasPassword: false, username: '', urls: [] });
    assert.equal(VS.quickCommand('password', note), null);
    assert.equal(VS.quickCommand('password', null), null);
  });

  it('moves the selection around the hits', () => {
    assert.equal(VS.moveSelection(0, 'down', 3), 1);
    assert.equal(VS.moveSelection(2, 'down', 3), 0);
    assert.equal(VS.moveSelection(0, 'up', 3), 2);
    assert.equal(VS.moveSelection(5, null, 3), 2, 'list got shorter');
    assert.equal(VS.moveSelection(1, 'down', 0), 0);
  });

  it('ranks hits: title start, word start, title, elsewhere; favourites first; no trash', () => {
    const list = [
      sum({ id: 'a'.repeat(20), title: 'Bausparkasse', subtitle: 'Vertrag' }),
      sum({ id: 'b'.repeat(20), title: 'Sparkasse (Anna)', subtitle: 'anna' }),
      sum({ id: 'c'.repeat(20), title: 'Sparkasse', subtitle: 'marc', fav: true }),
      sum({ id: 'd'.repeat(20), title: 'Online-Banking', subtitle: 'sparkasse-user' }),
      sum({ id: 'e'.repeat(20), title: 'Meine Sparkasse' }),
      sum({ id: 'f'.repeat(20), title: 'Sparkasse alt', trashed: true }),
    ];
    assert.deepEqual(VS.quickSearch(list, 'spark').map((e) => e.title), ['Sparkasse', 'Sparkasse (Anna)', 'Meine Sparkasse', 'Bausparkasse', 'Online-Banking']);
    assert.deepEqual(VS.quickSearch(list, '  '), []);
    assert.equal(VS.quickSearch(list, 'spark', 2).length, 2);
    assert.deepEqual(VS.quickSearch([sum({ title: 'Müller GmbH' })], 'mul').map((e) => e.title), ['Müller GmbH'], 'umlauts fold');
  });

  it('a web address as search text: exact host first, then only the domain, the ranking above within each', () => {
    const list = [
      sum({ id: 'a'.repeat(20), title: 'Cloud', urls: ['https://cloud.example.test'] }),
      sum({ id: 'b'.repeat(20), title: 'NAS', urls: ['https://NAS.example.test:5001/'] }),
      sum({ id: 'c'.repeat(20), title: 'Example', urls: ['https://nas.example.test.'], fav: true }),
      sum({ id: 'd'.repeat(20), title: 'WWW', urls: ['https://www.nas.example.test'] }),
      sum({ id: 'e'.repeat(20), title: 'Notiz example', urls: [] }),
    ];
    // "example" alone is no address: the title ranking only
    assert.deepEqual(VS.quickSearch(list, 'example').map((e) => e.title), ['Example', 'Notiz example', 'Cloud', 'NAS', 'WWW']);
    // the host: exact (fav first, then A–Z) › "www." and other hosts of the domain › the rest
    assert.deepEqual(VS.quickSearch(list, 'nas.example.test').map((e) => e.title), ['Example', 'NAS', 'WWW']);
    assert.deepEqual(VS.quickSearch(list, 'example.test').map((e) => e.title), ['Example', 'Cloud', 'NAS', 'WWW']);
    assert.equal(VS.looksLikeAddress('nas.example.test'), true);
    assert.equal(VS.looksLikeAddress('https://nas.example.test/login'), true);
    assert.equal(VS.looksLikeAddress('spark'), false);
    assert.equal(VS.looksLikeAddress('nas example.test'), false);
    assert.equal(VS.exactHost('https://WWW.Nas.Example.test.:5001/x'), 'www.nas.example.test');
    assert.equal(VS.hostFit(['https://cloud.example.test', 'nas.example.test'], 'https://nas.example.test/login'), 'host');
    assert.equal(VS.hostFit(['https://www.nas.example.test'], 'nas.example.test'), 'domain');
    assert.equal(VS.hostFit(['https://other.test'], 'nas.example.test'), null);
  });
});

describe('list', () => {
  const list = [
    sum({ id: 'a'.repeat(20), title: 'Amazon', subtitle: 'marc@x', host: 'amazon.de', vaultId: 'p'.repeat(20) }),
    sum({ id: 'b'.repeat(20), title: 'Netflix', subtitle: 'familie@x', host: 'netflix.com', vaultId: 's'.repeat(20), fav: true }),
    sum({ id: 'c'.repeat(20), title: 'DS218+ (NAS)', subtitle: 'admin', host: 'nas.gc.internal', urls: ['https://nas.gc.internal:5001'], vaultId: 'p'.repeat(20) }),
  ];

  it('filters by vault and every search word', () => {
    assert.equal(VS.filterEntries(list, { vaultId: 'p'.repeat(20) }).length, 2);
    assert.deepEqual(VS.filterEntries(list, { query: 'nas admin' }).map((e) => e.title), ['DS218+ (NAS)']);
    assert.deepEqual(VS.filterEntries(list, { query: 'gc.internal' }).map((e) => e.title), ['DS218+ (NAS)']);
    assert.equal(VS.filterEntries(list, { query: 'nothing' }).length, 0);
  });

  it('favourites first unless searching', () => {
    assert.deepEqual(VS.sections(list).map((s) => [s.key, s.items.length]), [['favorites', 1], ['all', 3]]);
    assert.deepEqual(VS.sections(list, { query: 'n' }).map((s) => s.key), ['all']);
    assert.deepEqual(VS.sections([list[0]]).map((s) => s.key), ['all']);
  });

  it('row text and chips', () => {
    assert.equal(VS.rowSub(list[2]), 'admin · nas.gc.internal');
    assert.equal(VS.rowSub(sum({ subtitle: '', host: null })), '');
    const vaults = [{ id: 'p'.repeat(20), name: 'Persönlich', personal: true, count: 168 }, { id: 's'.repeat(20), name: null, count: 15 }];
    assert.deepEqual(VS.filterChips(vaults, t).map((c) => c.label), [
      'vault.filter.count(name=vault.filter.all,count=183)', 'vault.filter.count(name=Persönlich,count=168)', 'vault.filter.count(name=…,count=15)',
    ]);
  });

  it('letter avatars with the Android tones', () => {
    assert.equal(VS.letter('ds218+'), 'D');
    assert.equal(VS.letter('  (ärger)'), 'Ä');
    assert.equal(VS.letter('—'), '#');
    assert.equal(VS.hashCode('hello'), 99162322, 'Java String.hashCode');
    assert.equal(VS.tone('Hello'), 99162322 % 5, 'by the lower-case title');
    for (const s of ['a', 'Netflix', 'Sparkasse', '']) assert.ok(VS.tone(s) >= 0 && VS.tone(s) <= 4);
  });
});

describe('texts', () => {
  it('header: entries · vaults · synced', () => {
    const st = { sync: { state: 'done' }, lastSyncAt: at(2026, 10, 23, 7, 42), pending: 0 };
    assert.equal(VS.headerText(t, { entries: 214, vaults: 3, status: st }, 'de', NOW), 'vault.head.entries.other(count=214) · vault.head.vaults.other(count=3) · vault.head.synced(time=07:42)');
    assert.equal(VS.headerText(t, { entries: 1, vaults: 1, status: { sync: { state: 'offline' }, pending: 2 } }, 'de', NOW), 'vault.head.entries.one(count=1) · vault.head.vaults.one(count=1) · vault.head.offline · vault.head.pending.other(count=2)');
    assert.match(VS.headerText(t, { entries: 0, vaults: 1, status: { sync: { state: 'idle' }, lastSyncAt: at(2026, 10, 22, 18, 3) } }, 'de', NOW), /vault\.time\.yesterday\(time=18:03\)/);
  });

  it('footer: auto-lock countdown', () => {
    const st = { unlocked: true, autoLockMinutes: 5 };
    assert.equal(VS.lockText(t, st, NOW - 48000, NOW), 'vault.foot.unlockedIn(time=4:12)');
    assert.equal(VS.lockText(t, st, NOW - 600000, NOW), 'vault.foot.unlockedIn(time=0:00)');
    assert.equal(VS.lockText(t, { unlocked: true, autoLockMinutes: 0 }, NOW, NOW), 'vault.foot.unlockedHidden');
    assert.equal(VS.lockText(t, { unlocked: false }, NOW, NOW), 'vault.foot.locked');
  });

  it('changed on device / relative days', () => {
    const s = sum({ updatedAt: new Date(at(2026, 10, 22, 18, 3)).toISOString(), device: 'Büro-PC' });
    assert.equal(VS.changedText(t, s, 'Persönlich', 'de', NOW), 'vault.changed(vault=Persönlich,when=vault.time.yesterday(time=18:03),device=Büro-PC)');
    assert.equal(VS.changedText(t, sum(), 'Persönlich', 'de', NOW), 'Persönlich');
    assert.equal(VS.when(at(2026, 10, 1, 8, 0), t, 'de', NOW), '01.10.2026');
    assert.equal(VS.when('nonsense', t, 'de', NOW), '');
  });

  it('errors: known codes and the rest', () => {
    assert.equal(VS.errorText({ ok: false, code: 'network' }, t), 'vault.err.offline');
    assert.equal(VS.errorText({ ok: false, code: 'wrong_password' }, t), 'vault.err.wrongPassword');
    assert.equal(VS.errorText({ ok: false, code: 'import_encrypted' }, t), 'vault.import.encrypted');
    assert.equal(VS.errorText({ ok: false, code: 'no_setup' }, t), 'vault.err.setupGone');
    assert.equal(VS.errorText({ ok: false, code: 'http_502' }, t), 'vault.err.generic(code=http_502)');
    assert.equal(VS.errorText(null, t), 'vault.err.generic(code=failed)');
  });

  it('emergency: waiting time and what is left', () => {
    assert.equal(VS.waitText(t, 48), 'vault.em.days.other(count=2)');
    assert.equal(VS.waitText(t, 24), 'vault.em.hours.other(count=24)');
    assert.equal(VS.waitText(t, 168), 'vault.em.days.other(count=7)');
    assert.equal(VS.waitText(t, 1), 'vault.em.hours.one(count=1)');
    assert.equal(VS.remainingText(t, new Date(NOW + (41 * 60 + 12) * 60000 + 5000).toISOString(), NOW), 'vault.em.remaining(hours=41,minutes=12)');
    assert.equal(VS.remainingText(t, new Date(NOW - 1000).toISOString(), NOW), 'vault.em.remaining(hours=0,minutes=0)');
    assert.equal(VS.emStatusKey('granted'), 'vault.em.status.granted');
    assert.equal(VS.emStatusKey('weird'), 'vault.em.status.ready');
  });

  it('import summary', () => {
    const res = { counts: { total: 186, logins: 172, withTotp: 21, notes: 9, cards: 0 }, duplicates: 4 };
    assert.deepEqual(VS.importChips(t, res.counts), ['vault.import.logins.other(count=172)', 'vault.import.totp.other(count=21)', 'vault.import.notes.other(count=9)']);
    assert.equal(VS.importCount(res), 182);
    assert.equal(VS.importCount(null), 0);
  });

  it('auto-lock choices', () => {
    assert.deepEqual(VS.autoLockChoices(t, [0, 1, 5, 15, 60]).map((c) => c.label), [
      'vault.settings.autoLockNow', 'vault.settings.autoLockAfter.one(count=1)', 'vault.settings.autoLockAfter.other(count=5)',
      'vault.settings.autoLockAfter.other(count=15)', 'vault.settings.autoLockAfter.other(count=60)',
    ]);
  });
});

describe('detail and edit draft', () => {
  it('rows per type, secrets marked, empty fields left out', () => {
    const rows = (type, fields) => VS.detailRows({ data: { type, fields } }).map((r) => `${r.key}${r.secret ? '*' : ''}${r.totp ? '#' : ''}`);
    assert.deepEqual(rows('login', { username: 'a', password: 'b', totp: 'JBSWY3DPEHPK3PXP' }), ['username', 'password*', 'totp*#']);
    assert.deepEqual(rows('login', { username: 'a' }), ['username']);
    assert.deepEqual(rows('card', { holder: 'M', number: '4111111111111111', expiry: '12/29', cvc: '123', pin: '0000' }), ['holder', 'number*', 'expiry', 'cvc*', 'pin*']);
    assert.deepEqual(rows('wifi', { ssid: 'Home', password: 'x', security: 'WPA2' }), ['ssid', 'password*', 'security']);
    // „Verstecktes Netz“ (fields.hidden): a row only when on, no copy, no secret
    assert.deepEqual(rows('wifi', { ssid: 'Home', hidden: 'true' }), ['ssid', 'hidden']);
    assert.deepEqual(rows('wifi', { ssid: 'Home', hidden: 'nein' }), ['ssid']);
    assert.equal(VS.detailRows({ data: { type: 'wifi', fields: { ssid: 'H', hidden: 'ja' } } })[1].check, true);
    assert.deepEqual(['true', 'TRUE', '1', 'ja', 'yes', ' yes '].map(VS.fieldOn), [true, true, true, true, true, true]);
    assert.deepEqual(['', 'false', '0', 'nein', null].map(VS.fieldOn), [false, false, false, false, false]);
    assert.ok(VS.FIELDS.wifi.some((f) => f.key === 'hidden' && f.check));
    // the draft keeps it as 'true', off removes it
    const on = VS.draftToData({ ...VS.emptyDraft('wifi'), fields: { ssid: 'H', hidden: 'true' } });
    assert.equal(on.fields.hidden, 'true');
    assert.equal(VS.draftToData({ ...VS.emptyDraft('wifi'), fields: { ssid: 'H', hidden: '' } }).fields.hidden, undefined);
    assert.deepEqual(rows('identity', { name: 'M', email: 'm@x', phone: '1', address: 'A\nB', birthday: '1.1.' }), ['name', 'email', 'phone', 'address', 'birthday']);
    assert.deepEqual(rows('note', { password: 'stray' }), []);
    assert.deepEqual(rows('unknown', {}), []);
  });

  it('masks', () => {
    assert.equal(VS.maskedNumber('4111 1111 1111 1234'), '•••• 1234');
    assert.equal(VS.mask('abc'), '••••••••');
    assert.equal(VS.mask('x'.repeat(40)).length, 14);
    assert.equal(VS.prettyCode('482913'), '482 913');
    assert.equal(VS.prettyCode('12345678'), '1234 5678');
  });

  it('entry → draft → entry JSON v1 keeps unknown keys and drops empty values', () => {
    const entry = {
      id: 'e'.repeat(20), vaultId: 'v'.repeat(20),
      data: { v: 1, type: 'login', title: ' GitHub ', fav: true, notes: '', urls: ['https://github.com'], apps: [], fields: { username: 'marc', password: 'p w ', totp: ' otpauth://totp/x?secret=JBSWY3DPEHPK3PXP ' }, custom: [{ name: 'PIN', value: '1', secret: true }], tags: ['dev'], future: { x: 1 } },
    };
    const d = VS.draftFrom(entry);
    assert.equal(d.id, entry.id);
    assert.deepEqual(d.extra, { future: { x: 1 } });
    assert.deepEqual(d.tags, ['dev']);
    d.custom.push({ name: '', value: '', secret: false });
    d.urls.push('  ');
    const out = VS.draftToData(d);
    assert.deepEqual(out, {
      tags: ['dev'], future: { x: 1 }, v: 1, type: 'login', title: 'GitHub', fav: true, urls: ['https://github.com'], apps: [],
      fields: { username: 'marc', password: 'p w ', totp: 'otpauth://totp/x?secret=JBSWY3DPEHPK3PXP' }, custom: [{ name: 'PIN', value: '1', secret: true }],
    });
    assert.equal(VS.draftChanged(d, VS.draftFrom(entry)), false, 'empty rows are no change');
    d.fields.password = 'new';
    assert.equal(VS.draftChanged(d, VS.draftFrom(entry)), true);
  });

  it('„Passt zu“: draft keeps match, writes only "exact", the domain removes the key, a later value stays', () => {
    const data = { v: 1, type: 'login', title: 'NAS', urls: ['https://nas.example.test'], apps: [], fields: {}, custom: [] };
    const entry = (extra) => ({ id: 'e'.repeat(20), vaultId: 'v'.repeat(20), data: { ...data, ...extra } });
    const plain = VS.draftFrom(entry({}));
    assert.equal(VS.matchChoice(plain), 'domain');
    assert.equal('match' in VS.draftToData(plain), false);
    VS.setMatch(plain, 'exact');
    assert.equal(VS.draftToData(plain).match, 'exact');
    assert.equal(VS.draftChanged(plain, VS.draftFrom(entry({}))), true);

    const exact = VS.draftFrom(entry({ match: 'exact' }));
    assert.equal(VS.matchChoice(exact), 'exact');
    assert.equal(exact.extra.match, undefined, 'match is no unknown key');
    assert.equal(VS.draftToData(exact).match, 'exact');
    VS.setMatch(exact, 'domain');
    assert.equal('match' in VS.draftToData(exact), false, 'back to the domain: the key goes');

    assert.equal('match' in VS.draftToData(VS.draftFrom(entry({ match: 'domain' }))), false);
    const later = VS.draftFrom(entry({ match: { mode: 'path' } }));
    assert.equal(VS.matchChoice(later), 'domain');
    assert.deepEqual(VS.draftToData(later).match, { mode: 'path' }, 'a value of a later version is kept unchanged');
    assert.equal(VS.draftChanged(later, VS.draftFrom(entry({ match: { mode: 'path' } }))), false);
    assert.equal('match' in VS.emptyDraft('login'), false);
  });

  it('„Passt zu“ in the detail: only "exact" with a web address, the default and other values show nothing', () => {
    const data = { v: 1, type: 'login', title: 'NAS', urls: ['https://nas.example.test'], apps: [], fields: {}, custom: [] };
    assert.equal(VS.matchShown({ ...data, match: 'exact' }), true);
    assert.equal(VS.matchShown(data), false, 'default: nothing');
    assert.equal(VS.matchShown({ ...data, match: 'domain' }), false);
    assert.equal(VS.matchShown({ ...data, match: { mode: 'path' } }), false, 'a later value: nothing');
    assert.equal(VS.matchShown({ ...data, match: 'exact', urls: [] }), false, 'no web address: nothing');
    assert.equal(VS.matchShown({ ...data, match: 'exact', urls: ['  '] }), false);
    assert.equal(VS.matchShown(null), false);
  });

  it('new drafts and what blocks a save', () => {
    const d = VS.emptyDraft('login', 'v'.repeat(20));
    assert.deepEqual(d.urls, ['']);
    assert.equal(VS.draftError(d), 'vault.edit.titleRequired');
    d.title = 'X';
    assert.equal(VS.draftError(d), null);
    assert.equal(VS.draftError({ ...d, vaultId: null }), 'vault.err.invalid');
    assert.equal(VS.emptyDraft('weird').type, 'login');
    assert.deepEqual(VS.emptyDraft('note').urls, []);
    assert.deepEqual(VS.draftToData(VS.emptyDraft('wifi', 'v')).fields, {});
  });

  it('web addresses that open', () => {
    assert.equal(VS.openableUrl('https://nas.gc.internal:5001'), 'https://nas.gc.internal:5001');
    assert.equal(VS.openableUrl('amazon.de/login'), 'https://amazon.de/login');
    assert.equal(VS.openableUrl('javascript:alert(1)'), null);
    assert.equal(VS.openableUrl('file:///C:/x'), null);
    assert.equal(VS.openableUrl('nas.local:5000'), 'https://nas.local:5000');
    assert.equal(VS.openableUrl('nas.local:5000/admin'), 'https://nas.local:5000/admin');
    assert.equal(VS.openableUrl('mailto:a@b.de'), null);
    assert.equal(VS.openableUrl('javascript:1'), null);
    assert.equal(VS.openableUrl('data:text/html,x'), null);
    assert.equal(VS.openableUrl('not a url'), null);
    assert.equal(VS.openableUrl(''), null);
  });
});

describe('master password, recovery key', () => {
  it('needs 12+ characters, not weak, both the same', () => {
    const good = { ok: true, good: true };
    assert.deepEqual(VS.masterCheck('', '', null), { ok: false, hint: null });
    assert.deepEqual(VS.masterCheck('short', '', { ok: true, good: false }), { ok: false, hint: 'vault.setup.pwRule' });
    assert.deepEqual(VS.masterCheck('aaaaaaaaaaaa', '', { ok: true, good: false }), { ok: false, hint: 'vault.setup.pwRule' });
    assert.deepEqual(VS.masterCheck('Sonne-Kanu-Turm-47', '', good), { ok: false, hint: null });
    assert.deepEqual(VS.masterCheck('Sonne-Kanu-Turm-47', 'Sonne-Kanu-Turm-48', good), { ok: false, hint: 'vault.setup.pwMismatch' });
    assert.deepEqual(VS.masterCheck('Sonne-Kanu-Turm-47', 'Sonne-Kanu-Turm-47', good), { ok: true, hint: 'vault.setup.pwMatch' });
  });

  it('strength view', () => {
    assert.deepEqual(VS.strengthView({ ok: true, strength: 'strong', words: 4 }, 'Sonne-Kanu-Turm-47', t), { level: 3, cls: 'is-strong', label: 'vault.strength.strong', detail: 'vault.strength.detail(chars=18,words=4)' });
    assert.equal(VS.strengthView(null, 'x', t).level, 0);
    assert.equal(VS.strengthView({ ok: true, strength: 'very_strong', words: 0 }, 'x', t).cls, 'is-very');
  });

  it('recovery key groups and length', () => {
    const k = 'K7QF-2MXP-9TRA-WD4B-H6NC-3ZLE-8VYU-P5SG-AAAA-BBBB-CCCC-DDDD-EEEE-FFFF';
    assert.equal(VS.recoveryGroups(k).length, 14);
    assert.equal(VS.recoveryComplete(k), true);
    assert.equal(VS.recoveryComplete(k.toLowerCase().replace(/-/g, ' ')), true);
    assert.equal(VS.recoveryComplete(k.slice(0, -1)), false);
  });
});

describe('screens and push targets', () => {
  it('gate from status()', () => {
    assert.equal(VS.gate(null), 'loading');
    assert.equal(VS.gate({ state: 'unavailable' }), 'unavailable');
    assert.equal(VS.gate({ state: 'error' }), 'error');
    assert.equal(VS.gate({ state: 'available', account: 'unknown' }), 'loading');
    assert.equal(VS.gate({ state: 'available', account: 'none' }), 'intro');
    assert.equal(VS.gate({ state: 'available', account: 'none', setupPending: true }), 'setup');
    assert.equal(VS.gate({ state: 'available', account: 'ready', unlocked: false }), 'unlock');
    assert.equal(VS.gate({ state: 'available', account: 'ready', unlocked: true, recovering: true }), 'newpw');
    assert.equal(VS.gate({ state: 'available', account: 'ready', unlocked: true }), 'home');
  });

  it('push context → sub page', () => {
    const v = 'V'.repeat(20);
    assert.deepEqual(VS.pushTarget({ topic: 'emergency', event: 'requested', emergencyId: 'a'.repeat(24), page: 'emergency' }), { page: 'emergency', vaultId: null, emergencyId: 'a'.repeat(24) });
    assert.deepEqual(VS.pushTarget({ topic: 'share', event: 'shared', vaultId: v, page: 'home' }), { page: 'vault', vaultId: v, emergencyId: null });
    assert.deepEqual(VS.pushTarget({ topic: 'share', vaultId: 'bad' }), { page: 'home', vaultId: null, emergencyId: null });
    assert.deepEqual(VS.pushTarget(null), { page: 'home', vaultId: null, emergencyId: null });
  });

  it('inbox entries from Vault (like core pushContext)', () => {
    const v = 'V'.repeat(20);
    assert.deepEqual(VS.entryContext({ topic: 'plugin:gatecontrol-vault:share', data: { vault: { event: 'shared', vault: v } } }), { topic: 'share', event: 'shared', vaultId: v, emergencyId: null, page: 'home' });
    assert.equal(VS.entryContext({ topic: 'plugin:gatecontrol-vault:emergency', data: {} }).page, 'emergency');
    assert.equal(VS.entryContext({ topic: 'system' }), null);
    assert.equal(VS.entryContext(null), null);
  });

  it('people one can add: not yet a member, with Vault first', () => {
    const people = [{ id: 1, name: 'Klara', hasVault: false }, { id: 2, name: 'Oma Ruth', hasVault: true }, { id: 3, name: 'Jonas', hasVault: true }, { id: 4, name: 'Anna', hasVault: true }];
    assert.deepEqual(VS.candidates(people, [{ userId: 4 }]).map((p) => p.name), ['Jonas', 'Oma Ruth', 'Klara']);
    assert.equal(VS.roleHint('manage'), 'vault.roleHint.manage');
    assert.equal(VS.roleLabel('owner'), 'vault.role.read');
  });
});

describe('Wi-Fi networks nearby (Wi-Fi entries)', () => {
  it('answer of vault.wifiScan → list / empty / error', () => {
    const v = VS.wifiScanView({ ok: true, networks: [
      { ssid: 'Heim', security: 'WPA2/WPA3', signal: 81.6, connected: true },
      { ssid: '', security: 'WPA2', signal: 90 },
      { ssid: 'Gast', security: 'Offen', signal: 140 },
      { ssid: 'Alt', security: 'TKIP-irgendwas', signal: -5 },
      null, 'x', { ssid: 42 },
    ] }, t);
    assert.equal(v.kind, 'list');
    assert.deepEqual(v.networks, [
      { ssid: 'Heim', security: 'WPA2/WPA3', signal: 82, connected: true },
      { ssid: 'Gast', security: 'Offen', signal: 100, connected: false },
      { ssid: 'Alt', security: '', signal: 0, connected: false },
    ]);
    assert.deepEqual(VS.wifiScanView({ ok: true, networks: [] }, t), { kind: 'empty' });
    assert.deepEqual(VS.wifiScanView({ ok: true }, t), { kind: 'empty' });
  });

  it('errors: helpful texts, location settings only for location_denied', () => {
    const loc = VS.wifiScanView({ ok: false, code: 'location_denied' }, t);
    assert.deepEqual(loc, { kind: 'error', code: 'location_denied', title: 'vault.wifi.err.locationTitle', text: 'vault.wifi.err.location', settings: true });
    for (const [code, key] of [['no_adapter', 'noAdapter'], ['service_off', 'serviceOff'], ['radio_off', 'radioOff'], ['failed', 'failed']]) {
      const e = VS.wifiScanView({ ok: false, code }, t);
      assert.deepEqual([e.kind, e.text, e.settings, e.title], ['error', `vault.wifi.err.${key}`, false, null], code);
    }
    assert.equal(VS.wifiScanView({ ok: false, code: 'locked' }, t).text, 'vault.err.locked');
    assert.equal(VS.wifiScanView(null, t).text, 'vault.wifi.err.failed');
  });

  it('signal arcs and the second line of a row', () => {
    assert.deepEqual([0, 10, 25, 49, 50, 74, 75, 100].map(VS.wifiBars), [0, 0, 1, 1, 2, 2, 3, 3]);
    assert.equal(VS.wifiRowSub({ ssid: 'Heim', security: 'WPA2', signal: 78 }, t), 'WPA2 · vault.wifi.signal(percent=78)');
    assert.equal(VS.wifiRowSub({ ssid: 'Gast', security: 'Offen', signal: 40 }, t), 'vault.wifi.open · vault.wifi.signal(percent=40)');
    assert.equal(VS.wifiSecurityLabel('', t), 'vault.wifi.unknown');
  });

  it('a picked network fills name and security, the title only while empty', () => {
    const d = VS.emptyDraft('wifi', 'v'.repeat(20));
    d.fields.password = 'geheim';
    VS.applyWifi(d, { ssid: 'FRITZ!Box 7590', security: 'WPA2/WPA3', signal: 70, connected: true });
    assert.deepEqual([d.title, d.fields.ssid, d.fields.security, d.fields.password], ['FRITZ!Box 7590', 'FRITZ!Box 7590', 'WPA2/WPA3', 'geheim']);
    d.title = 'Zuhause';
    VS.applyWifi(d, { ssid: 'Nachbar', security: '', signal: 20 });
    assert.deepEqual([d.title, d.fields.ssid, d.fields.security], ['Zuhause', 'Nachbar', 'WPA2/WPA3'], 'unknown security keeps the old value');
    assert.equal(VS.draftToData(d).fields.ssid, 'Nachbar');
    assert.equal(VS.applyWifi(d, { ssid: '' }), d);
  });

  it('the view puts SSIDs in the DOM only as text and opens only the location settings page', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'vault-view.js'), 'utf8');
    const dlg = src.slice(src.indexOf('function wifiDialog'), src.indexOf('// ── Trash'));
    assert.ok(dlg.length > 500);
    assert.match(dlg, /text: net\.ssid/);
    assert.doesNotMatch(dlg, /innerHTML|insertAdjacentHTML|outerHTML/);
    assert.deepEqual([...dlg.matchAll(/openExternal\(([^)]*)\)/g)].map((m) => m[1]), ['\'ms-settings:privacy-location\'']);
    assert.match(src, /typeof api\.wifiScan === 'function'/, 'the button needs a core with vault:wifi-scan');
  });
});

describe('2FA key from a QR code ("QR-Code scannen")', () => {
  const A = 'otpauth://totp/Example:anna%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Example';
  const B = 'otpauth://totp/ACME%20Co:john.doe?secret=GEZDGNBVGY3TQOJQ&issuer=ACME+Co&digits=8&period=60&algorithm=SHA256';

  it('issuer and account of an otpauth URI', () => {
    assert.deepEqual(VS.totpQrInfo(A), { issuer: 'Example', account: 'anna@example.com' });
    assert.deepEqual(VS.totpQrInfo(B), { issuer: 'ACME Co', account: 'john.doe' });
    assert.deepEqual(VS.totpQrInfo('otpauth://totp/GitHub:octo?secret=JBSWY3DPEHPK3PXP'), { issuer: 'GitHub', account: 'octo' }, 'issuer from the label');
    assert.deepEqual(VS.totpQrInfo('otpauth://totp/alice%40google.com?secret=JBSWY3DPEHPK3PXP&issuer=Google'), { issuer: 'Google', account: 'alice@google.com' });
    assert.deepEqual(VS.totpQrInfo('OTPAUTH://TOTP?secret=JBSWY3DPEHPK3PXP'), { issuer: '', account: '' });
    assert.deepEqual(VS.totpQrInfo('otpauth://totp/%E0%A4%A?secret=x'), { issuer: '', account: '%E0%A4%A' }, 'broken escapes stay text');
    assert.deepEqual(VS.totpQrInfo('otpauth://hotp/X:y?secret=x'), { issuer: '', account: '' });
    assert.deepEqual(VS.totpQrInfo(null), { issuer: '', account: '' });
  });

  it('answer of vault.totpQr → list / error / cancelled', () => {
    const v = VS.totpQrView({ ok: true, uris: [A, A, B, 'otpauth://hotp/x?secret=A', 'https://x', 42, 'otpauth://totp/?secret=JBSWY3DPEHPK3PXP'] }, 'screen', t);
    assert.equal(v.kind, 'list');
    assert.deepEqual(v.codes.map((c) => [c.title, c.sub]), [['Example', 'anna@example.com'], ['ACME Co', 'john.doe'], ['vault.qr.unnamed', '']]);
    assert.equal(v.codes[1].uri, B);
    assert.deepEqual(VS.totpQrView({ ok: true, uris: [] }, 'file', t), { kind: 'error', code: 'none_found', text: 'vault.qr.err.noneFile' });
    assert.deepEqual(VS.totpQrView({ ok: false, code: 'none_found' }, 'screen', t).text, 'vault.qr.err.noneScreen');
    assert.deepEqual(VS.totpQrView({ ok: false, code: 'none_found' }, 'clipboard', t).text, 'vault.qr.err.noneClipboard');
    assert.deepEqual(VS.totpQrView({ ok: false, code: 'cancelled' }, 'file', t), { kind: 'cancelled' });
    for (const [code, key] of [['hotp', 'hotp'], ['invalid_code', 'invalid'], ['no_image', 'noImage'], ['failed', 'failed']]) {
      assert.deepEqual(VS.totpQrView({ ok: false, code }, 'clipboard', t), { kind: 'error', code, text: `vault.qr.err.${key}` }, code);
    }
    assert.equal(VS.totpQrView({ ok: false, code: 'unsupported' }, 'file', t).text, 'vault.qr.err.unsupportedFile');
    assert.equal(VS.totpQrView({ ok: false, code: 'unsupported' }, 'screen', t).text, 'vault.qr.err.unsupportedScreen');
    assert.equal(VS.totpQrView({ ok: false, code: 'locked' }, 'screen', t).text, 'vault.err.locked');
    assert.equal(VS.totpQrView(null, 'screen', t).text, 'vault.qr.err.failed');
    assert.equal(VS.totpQrBusy('clipboard', t), 'vault.qr.busyClipboard');
    assert.equal(VS.totpQrBusy('nope', t), 'vault.qr.busyScreen');
    assert.deepEqual(VS.QR_SOURCES, ['screen', 'clipboard', 'file']);
  });

  it('a picked code fills the 2FA field, the title and (login) the user name only while empty', () => {
    const d = VS.emptyDraft('login', 'v'.repeat(20));
    VS.applyTotpQr(d, ` ${A} `);
    assert.deepEqual([d.title, d.fields.username, d.fields.totp], ['Example', 'anna@example.com', A]);
    d.title = 'Mein Konto';
    d.fields.username = 'anna';
    VS.applyTotpQr(d, B);
    assert.deepEqual([d.title, d.fields.username, d.fields.totp], ['Mein Konto', 'anna', B], 'own title / user name stay');
    assert.equal(VS.draftToData(d).fields.totp, B);
    // a 2FA entry has no user name field
    const totp = VS.emptyDraft('totp', 'v'.repeat(20));
    VS.applyTotpQr(totp, A);
    assert.deepEqual([totp.title, totp.fields.username, totp.fields.totp], ['Example', undefined, A]);
    // the account is no user name: the issuer again, blanks
    const l2 = VS.emptyDraft('login', 'v'.repeat(20));
    VS.applyTotpQr(l2, 'otpauth://totp/GitHub?secret=JBSWY3DPEHPK3PXP&issuer=GitHub');
    assert.deepEqual([l2.title, l2.fields.username], ['GitHub', undefined]);
    const l3 = VS.emptyDraft('login', 'v'.repeat(20));
    VS.applyTotpQr(l3, 'otpauth://totp/Bank:Max%20Mustermann?secret=JBSWY3DPEHPK3PXP');
    assert.deepEqual([l3.title, l3.fields.username], ['Bank', undefined]);
    const l4 = VS.emptyDraft('login', 'v'.repeat(20));
    VS.applyTotpQr(l4, 'otpauth://totp/octo?secret=JBSWY3DPEHPK3PXP');
    assert.deepEqual([l4.title, l4.fields.username], ['octo', 'octo'], 'only an account: title and user name');
    // not a TOTP URI: nothing changes
    const same = VS.emptyDraft('login', 'v'.repeat(20));
    VS.applyTotpQr(same, 'otpauth://hotp/x?secret=JBSWY3DPEHPK3PXP');
    VS.applyTotpQr(same, 'JBSWY3DPEHPK3PXP');
    assert.deepEqual([same.title, same.fields], ['', {}]);
    assert.equal(VS.applyTotpQr(null, A), null);
  });

  it('e-mail addresses and user names, not names with blanks', () => {
    for (const ok of ['anna@example.com', 'octo', 'john.doe', 'max_m-1', 'a+b@c.de']) assert.equal(VS.looksLikeUser(ok), true, ok);
    for (const no of ['', 'x', 'Max Mustermann', 'a:b', '+49 170 1234', 'anna@', '@x.de', 'x'.repeat(70)]) assert.equal(VS.looksLikeUser(no), false, no);
  });

  it('the view: a button next to the 2FA key, labels only as text, the core call', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'vault-view.js'), 'utf8');
    const dlg = src.slice(src.indexOf('function qrMenu'), src.indexOf('// ── Trash'));
    assert.ok(dlg.length > 500);
    assert.match(dlg, /text: c\.title/);
    assert.match(dlg, /text: c\.sub/);
    assert.doesNotMatch(dlg, /innerHTML|insertAdjacentHTML|outerHTML/);
    assert.match(dlg, /call\(api\.totpQr, source\)/);
    assert.match(src, /f\.totp && typeof api\.totpQr === 'function'/, 'the button needs a core with vault:totp-qr');
  });
});

describe('Windows Hello (unlock screen, quick search, settings)', () => {
  const st = (o = {}) => ({ state: 'available', account: 'ready', unlocked: false, hello: true, helloAvailable: true, helloReason: null, helloBlocked: false, ...o });

  it('unlock: Windows Hello first while on and usable; why not otherwise; the key changes with it', () => {
    assert.deepEqual(VS.helloView(st(), t), { primary: true, hint: null, key: 'on' });
    assert.deepEqual(VS.helloView(st({ helloAvailable: false, helloReason: 'unknown' }), t).primary, true, 'not checked yet: the prompt itself tells');
    assert.deepEqual(VS.helloView(st({ hello: false }), t), { primary: false, hint: null, key: 'off' });
    assert.deepEqual(VS.helloView(null, t), { primary: false, hint: null, key: 'off' });
    assert.deepEqual(VS.helloView(st({ helloBlocked: true }), t), { primary: false, hint: 'vault.hello.blocked', key: 'blocked' });
    assert.deepEqual(VS.helloView(st({ helloAvailable: false, helloReason: 'remote_session' }), t), { primary: false, hint: 'vault.hello.reason.remote', key: 'na:remote_session' });
    assert.equal(VS.helloView(st({ helloAvailable: false, helloReason: 'weird' }), t).hint, 'vault.hello.reason.error');
  });

  it('settings: off only while usable, on can always be turned off; the way to Windows sign-in options', () => {
    assert.deepEqual(VS.helloSetting(st({ hello: false }), t), { on: false, disabled: false, text: 'vault.hello.text', setup: false });
    assert.deepEqual(VS.helloSetting(st({ hello: false, helloAvailable: false, helloReason: 'not_set_up' }), t),
      { on: false, disabled: true, text: 'vault.hello.reason.notSetUp', setup: true });
    assert.deepEqual(VS.helloSetting(st({ hello: false, helloAvailable: false, helloReason: 'unsupported_os' }), t).setup, false);
    assert.deepEqual(VS.helloSetting(st({ helloAvailable: false, helloReason: 'remote_session' }), t),
      { on: true, disabled: false, text: 'vault.hello.text vault.hello.reason.remote', setup: false });
  });

  it('errors of Windows Hello have their own lines', () => {
    for (const [code, k] of [['hello_cancelled', 'vault.err.helloCancelled'], ['hello_locked', 'vault.err.helloLocked'], ['hello_failed', 'vault.err.helloFailed'],
      ['hello_invalid', 'vault.err.helloInvalid'], ['hello_blocked', 'vault.hello.blocked'], ['hello_unavailable', 'vault.err.helloUnavailable'],
      ['hello_off', 'vault.err.helloOff'], ['hello_on', 'vault.err.helloOn']]) {
      assert.equal(VS.errorText({ ok: false, code }, t), k);
    }
  });
});

describe('page wiring', () => {
  const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

  it('index.html loads state before view, the quick window has its own page', () => {
    const html = read('src', 'renderer', 'index.html');
    const a = html.indexOf('src="vault-state.js"');
    const b = html.indexOf('src="vault-view.js"');
    assert.ok(a > 0 && b > a && b < html.indexOf('src="renderer.js"'));
    assert.match(html, /href="styles\/vault\.css"/);
    assert.match(html, /id="nav-vault"[^>]*hidden/);
    const quick = read('src', 'renderer', 'vault-quick.html');
    assert.ok(quick.indexOf('src="vault-state.js"') < quick.indexOf('src="vault-quick.js"'));
    assert.match(quick, /script-src 'self'/);
  });

  it('views never use innerHTML / insertAdjacentHTML / eval', () => {
    for (const f of ['vault-view.js', 'vault-quick.js', 'vault-state.js']) {
      const src = read('src', 'renderer', f);
      assert.doesNotMatch(src, /\.(?:innerHTML|outerHTML)\s*=|insertAdjacentHTML\(|document\.write\(|\beval\(|new Function\(/, f);
    }
  });

  it('every vault.* key the views use exists in de and en', () => {
    const APIKEY_PLURALS = ['vault.import.apikeys', 'vault.apikey.expiry.soon', 'vault.apikey.expiry.expired', 'vault.apikey.tag.soon', 'vault.apikey.in',
      'vault.apikey.banner.expired', 'vault.apikey.banner.soon', 'vault.apikey.banner.soonAlso', 'vault.apikey.notes.banner', 'vault.apikey.notes.found',
      'vault.apikey.notes.createN', 'vault.apikey.notes.go', 'vault.apikey.notes.done',
      // tags (1.7.0)
      'vault.tags.lineCount', 'vault.tags.nEntries', 'vault.tags.manageCount', 'vault.tags.inEntries', 'vault.tags.untaggedN', 'vault.tags.removeGo',
      'vault.tags.changeIn', 'vault.tags.changeN', 'vault.tags.dropIn', 'vault.tags.dropN', 'vault.tags.sharedWith', 'vault.tags.keptRo',
      'vault.tags.keptLocked', 'vault.tags.renamed', 'vault.tags.removed', 'vault.tags.queued', 'vault.tags.failed',
      'vault.import.tagCount', 'vault.import.tagEntries', 'vault.import.untaggedN', 'vault.import.recycledN'];
    const flat = (o, pre = '', out = {}) => { for (const [k, v] of Object.entries(o)) { const key = pre ? `${pre}.${k}` : k; if (v && typeof v === 'object') flat(v, key, out); else out[key] = v; } return out; };
    const de = flat(JSON.parse(read('src', 'i18n', 'de.json')));
    const en = flat(JSON.parse(read('src', 'i18n', 'en.json')));
    const keys = new Set();
    const files = ['vault-view.js', 'vault-quick.js', 'vault-state.js'].map((f) => read('src', 'renderer', f)).join('\n') + read('src', 'renderer', 'renderer.js') + read('src', 'renderer', 'index.html');
    for (const m of files.matchAll(/['"`](vault\.[A-Za-z0-9_.]+)['"`]/g)) if (!m[1].endsWith('.')) keys.add(m[1]);
    // built at runtime
    for (const tp of VS.TYPES) { keys.add(`vault.type.${tp}`); keys.add(`vault.newType.${tp}`); }
    for (const f of Object.values(VS.FIELDS).flat()) keys.add(VS.fieldLabel(f.key));
    for (const r of VS.ROLES) { keys.add(VS.roleLabel(r)); keys.add(VS.roleHint(r)); }
    for (const s of ['ready', 'requested', 'granted']) keys.add(VS.emStatusKey(s));
    for (const s of ['weak', 'fair', 'strong', 'very_strong']) keys.add(`vault.strength.${s}`);
    for (const s of ['conflict', 'limit', 'refused']) keys.add(`vault.notice.${s}`);
    for (const s of ['favorites', 'all']) keys.add(`vault.section.${s}`);
    for (const p of ['vault.head.entries', 'vault.head.vaults', 'vault.head.pending', 'vault.unreadable', 'vault.stuck', 'vault.em.hours', 'vault.em.days', 'vault.import.found',
      'vault.import.logins', 'vault.import.totp', 'vault.import.notes', 'vault.import.cards', 'vault.import.dupes', 'vault.import.button', 'vault.import.done',
      'vault.settings.autoLockAfter', 'vault.vaults.members', ...APIKEY_PLURALS]) { keys.add(`${p}.one`); keys.add(`${p}.other`); }
    for (const k of ['kbdEnter', 'kbdB', 'kbdT', 'kbdO', 'password', 'username', 'totp', 'url']) keys.add(`vault.quick.${k}`);
    // API keys: templates, environments, reminder, quick choices, formats, labels — built at runtime
    for (const p of VS.PRESETS) { keys.add(`vault.apikey.preset.${p}`); keys.add(`vault.apikey.presetHint.${p}`); for (const f of ['secret', 'keyId', 'envName']) keys.add(VS.apikeyLabel(f, p)); }
    for (const e of VS.ENVIRONMENTS) keys.add(`vault.apikey.env.${e}`);
    for (const n of VS.REMIND) keys.add(`vault.apikey.remind.${n}`);
    for (const [q] of VS.EXPIRY_QUICK) keys.add(`vault.apikey.quick.${q}`);
    for (const k of ['github-classic', 'github-fine', 'github-oauth', 'aws-key-id', 'aws-temp-key-id', 'stripe-live', 'stripe-test', 'gitlab-pat', 'slack-bot', 'slack-user', 'ssh-private', 'ssh-public', 'pem-private', 'pem']) keys.add(`vault.apikey.kind.${k}`);
    for (const p of VS.PRESETS) for (const c of VS.presetCustom(p, (k) => k)) keys.add(c.name);
    for (const k of [['folders'], ['collections'], ['groups'], ['tags'], ['folders', 'collections']]) keys.add(VS.importTagKey(k));
    // errorText table
    const state = read('src', 'renderer', 'vault-state.js');
    for (const m of state.matchAll(/'(vault\.(?:err|import|hello(?:\.reason)?)\.[A-Za-z]+)'/g)) keys.add(m[1]);
    const plurals = new Set(['vault.head.entries', 'vault.head.vaults', 'vault.head.pending', 'vault.unreadable', 'vault.stuck', 'vault.em.hours', 'vault.em.days', 'vault.import.found', 'vault.import.logins', 'vault.import.totp', 'vault.import.notes', 'vault.import.cards', 'vault.import.dupes', 'vault.import.button', 'vault.import.done', 'vault.settings.autoLockAfter', 'vault.vaults.members', ...APIKEY_PLURALS]);
    assert.ok(keys.size > 200, `only ${keys.size} keys found`);
    for (const k of keys) {
      if (plurals.has(k)) continue;
      assert.ok(k in de, `de: ${k}`);
      assert.ok(k in en, `en: ${k}`);
    }
  });
});

describe('Wi-Fi shares (plugin 1.4.0)', () => {
  const S1 = { id: 'a'.repeat(24), target: 'wall', expiresAt: new Date(NOW + 299000).toISOString(), createdBy: 'Anna', canEnd: true, current: true };
  it('shareView: checked records, targets', () => {
    const v = VS.shareView({ ok: true, shares: [S1, { ...S1, id: 'x' }, { ...S1, target: 'tv' }, { ...S1, id: 'b'.repeat(24), target: 'portal', expiresAt: null, current: false, canEnd: false }], targets: { wall: true } });
    assert.deepEqual(v.shares.map((x) => [x.target, x.canEnd, x.current, x.expiresAt === null]), [['wall', true, true, false], ['portal', false, false, true]]);
    assert.deepEqual(v.targets, { wall: true, portal: true });
    assert.deepEqual(VS.shareView(null), { shares: [], targets: { wall: false, portal: true } });
  });
  it('shareStarts: one per target, the wall only with the Familie plugin, writers only', () => {
    const v = VS.shareView({ shares: [S1], targets: { wall: true } });
    assert.deepEqual(VS.shareStarts(v, true), ['portal']);
    assert.deepEqual(VS.shareStarts(VS.shareView({ shares: [], targets: { wall: false } }), true), ['portal']);
    assert.deepEqual(VS.shareStarts(VS.shareView({ shares: [], targets: { wall: true } }), true), ['wall', 'portal']);
    assert.deepEqual(VS.shareStarts(v, false), []);
  });
  it('shareLeftText and shareErrorText', () => {
    assert.equal(VS.shareLeftText(t, S1.expiresAt, NOW), 'vault.wifiShare.leftMin(time=4:59)');
    assert.equal(VS.shareLeftText(t, new Date(NOW + 5 * 3600000).toISOString(), NOW), 'vault.wifiShare.leftHours(n=5)');
    assert.equal(VS.shareLeftText(t, new Date(NOW + 3 * 86400000).toISOString(), NOW), 'vault.wifiShare.leftDays(n=3)');
    assert.equal(VS.shareLeftText(t, null, NOW), 'vault.wifiShare.forever');
    assert.equal(VS.shareLeftText(t, new Date(NOW - 1).toISOString(), NOW), 'vault.wifiShare.expired');
    assert.equal(VS.shareErrorText({ ok: false, code: 'no_wall' }, t), 'vault.wifiShare.err.noWall');
    assert.equal(VS.shareErrorText({ ok: false, code: 'limit' }, t), 'vault.wifiShare.err.limit', 'not "the vault is full"');
    assert.equal(VS.shareErrorText({ ok: false, code: 'forbidden' }, t), 'vault.err.forbidden');
  });
  it('wifiShareable: a Wi-Fi entry with a network name; the texts exist in both locales', () => {
    assert.equal(VS.wifiShareable({ type: 'wifi', fields: { ssid: 'Gäste' } }), true);
    assert.equal(VS.wifiShareable({ type: 'wifi', fields: {} }), false);
    assert.equal(VS.wifiShareable({ type: 'login', fields: { ssid: 'x' } }), false);
    const de = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'i18n', 'de.json'), 'utf8')).vault.wifiShare;
    const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'i18n', 'en.json'), 'utf8')).vault.wifiShare;
    for (const k of VS.SHARE_DURATIONS) assert.ok(de.d[k] && en.d[k], k);
    assert.deepEqual(Object.keys(de).sort(), Object.keys(en).sort());
    assert.match(de.warnWall, /Passwort/);
    assert.match(de.warnPortal, /alle angemeldeten Portal-Nutzer/);
  });
});

describe('API keys (type apikey) and entries of a later version', () => {
  const day = (iso) => { const [y, m, d] = iso.split('-').map(Number); return at(y, m, d, 12, 0); };
  const key = (o = {}) => sum({ type: 'apikey', title: 'AWS Deploy', subtitle: 'AWS', username: '', hasPassword: false, hasSecret: true, service: 'AWS', environment: 'production', keyIdHint: 'AKIA…WXYZ', preset: 'aws', expires: null, remind: 14, ...o });

  it('the seventh type: fields, labels by template, list line, search', () => {
    assert.ok(VS.TYPES.includes('apikey'));
    assert.deepEqual(VS.FIELDS.apikey.map((f) => f.key), ['service', 'environment', 'keyId', 'secret', 'envName', 'scopes', 'expires', 'created', 'rotated']);
    assert.equal(VS.apikeyLabel('secret', 'aws'), 'vault.apikey.f.awsSecret');
    assert.equal(VS.apikeyLabel('keyId', 'oauth'), 'vault.apikey.f.clientId');
    assert.equal(VS.apikeyLabel('secret', 'generic'), 'vault.field.secret');
    assert.equal(VS.presetOf({ fields: { preset: 'nope' } }), 'generic');
    assert.equal(VS.entrySub(key(), t), 'AWS · vault.apikey.env.production · AKIA…WXYZ');
    assert.equal(VS.entrySub(key({ service: '', environment: '', keyIdHint: '', envName: 'DEPLOY_TOKEN' }), t), 'DEPLOY_TOKEN');
    assert.equal(VS.entrySub(sum(), t), 'marc · github.com');
    assert.equal(VS.filterEntries([key({ envName: 'AWS_SECRET_ACCESS_KEY' })], { query: 'secret_access' }).length, 1, 'the variable name is searched');
  });

  it('detail rows: masked secret, chips, dates; a later version: every field masked under its own name', () => {
    const rows = VS.detailRows({ data: { type: 'apikey', fields: { preset: 'aws', service: 'AWS', environment: 'production', keyId: 'id', secret: 's', scopes: 'a, b', expires: '2026-12-14', remind: '14' } } });
    assert.deepEqual(rows.map((r) => [r.key, r.label]), [['service', 'vault.field.service'], ['environment', 'vault.field.environment'], ['keyId', 'vault.apikey.f.awsKeyId'], ['secret', 'vault.apikey.f.awsSecret'], ['scopes', 'vault.field.scopes'], ['expires', 'vault.field.expires']]);
    const secret = rows.find((r) => r.key === 'secret');
    assert.ok(secret.secret && secret.multiline && secret.copy === 'secret');
    assert.ok(rows.find((r) => r.key === 'environment').env && !rows.find((r) => r.key === 'environment').copy);
    const later = VS.detailRows({ data: { type: 'spaceship', fields: { warp: '9', crew: '3', empty: '' } } });
    assert.deepEqual(later.map((r) => [r.key, r.label, r.rawLabel, r.secret]), [['crew', 'crew', true, true], ['warp', 'warp', true, true]]);
    assert.equal(VS.isKnown('spaceship'), false);
    assert.equal(VS.entrySub(sum({ type: 'spaceship', known: false }), t), 'vault.unknown.row');
  });

  it('a later version\'s entry is never saved here', () => {
    const d = VS.draftFrom({ id: 'e'.repeat(20), vaultId: 'v'.repeat(20), data: { type: 'spaceship', title: 'Zukunft' } });
    assert.equal(d.type, 'spaceship');
    assert.equal(VS.draftError(d), 'vault.err.invalid');
  });

  it('quick search: Enter copies an API key\'s secret', () => {
    assert.deepEqual(VS.quickCommand('password', key()), { kind: 'copy', field: 'secret' });
    assert.equal(VS.quickCommand('password', key({ hasSecret: false })), null);
  });

  it('new draft by template, template switch, recognised formats', () => {
    const tt = (k) => k;
    const d = VS.emptyDraft('apikey', 'v'.repeat(20), { preset: 'ssh', today: '2026-12-05', custom: VS.presetCustom('ssh', tt) });
    assert.deepEqual(d.fields, { preset: 'ssh', remind: '14', created: '2026-12-05' });
    assert.deepEqual(d.custom, [{ name: 'vault.apikey.custom.passphrase', value: '', secret: true, tpl: true }]);
    VS.applyPreset(d, 'aws', tt);
    assert.deepEqual(d.custom.map((c) => c.name), ['vault.apikey.custom.region'], 'an empty suggestion makes way for the new one');
    d.title = 'AWS';
    assert.deepEqual(VS.draftToData(d).custom, [], 'an empty suggestion is not saved');
    d.custom[0].value = 'eu-central-1';
    assert.deepEqual(VS.draftToData(d).custom, [{ name: 'vault.apikey.custom.region', value: 'eu-central-1', secret: false }]);
    const g = VS.emptyDraft('apikey', 'v'.repeat(20), { preset: 'generic' });
    const filled = VS.applyDetection(g, { preset: 'github-token', service: 'GitHub', kind: 'github-classic' }, tt);
    assert.deepEqual(filled, ['service', 'preset']);
    assert.deepEqual([g.fields.service, g.fields.preset], ['GitHub', 'github-token']);
    assert.deepEqual(VS.applyDetection(g, { preset: 'generic', service: 'Stripe', kind: 'stripe-test', environment: 'test' }, tt), ['environment'], 'a filled service stays');
    assert.equal(VS.detectHint(t, { kind: 'github-classic' }, ['service']).text, 'vault.apikey.detected(what=vault.apikey.kind.github-classic)');
    assert.equal(VS.detectHint(t, { kind: 'aws-key-id' }, []).cls, 'is-warn');
    assert.equal(VS.detectHint(t, null, []), null);
  });

  it('expiry: state, tag, value, notice, banner, the list by date', () => {
    const now = day('2026-12-05');
    assert.deepEqual(VS.expiryOf(key({ expires: '2026-12-14' }), now), { expires: '2026-12-14', days: 9, remind: 14, state: 'soon' });
    assert.equal(VS.expiryOf(key({ expires: '2026-12-14', remind: 0 }), now).state, 'ok');
    assert.equal(VS.expiryOf({ type: 'apikey', fields: { expires: '2026-12-01', remind: '0' } }, now).state, 'expired');
    assert.equal(VS.expiryOf({ type: 'apikey', fields: { expires: '2026-12-20', remind: '30' } }, now).state, 'soon');
    assert.equal(VS.expiryOf(key(), now), null);
    const soon = VS.expiryOf(key({ expires: '2026-12-14' }), now);
    const gone = VS.expiryOf(key({ expires: '2026-12-01' }), now);
    assert.deepEqual(VS.expiryTag(t, soon), { cls: 'c-warn', text: 'vault.apikey.tag.soon.other(count=9)' });
    assert.deepEqual(VS.expiryTag(t, gone), { cls: 'c-err', text: 'vault.apikey.tag.expired' });
    assert.equal(VS.expiryTag(t, VS.expiryOf(key({ expires: '2026-12-06' }), now)).text, 'vault.apikey.tag.soon.one(count=1)');
    assert.equal(VS.expiryTag(t, VS.expiryOf(key({ expires: '2026-12-05' }), now)).text, 'vault.apikey.tag.today');
    assert.equal(VS.expiryValue(t, soon, 'de'), 'vault.apikey.row(date=14.12.2026,when=vault.apikey.in.other(count=9))');
    assert.equal(VS.expiryValue(t, VS.expiryOf(key({ expires: '2027-12-14' }), now), 'de'), '14.12.2027');
    assert.deepEqual(VS.expiryNotice(t, gone, 'de'), { kind: 'err', text: 'vault.apikey.expiry.expired.other(count=4,date=01.12.2026)', hint: 'vault.apikey.expiry.expiredHint' });
    assert.equal(VS.expiryNotice(t, soon, 'de').kind, 'warn');
    const off = VS.expiryOf(key({ expires: '2026-12-01', remind: 0 }), now);
    assert.equal(off.state, 'expired');
    assert.equal(VS.expiryNotice(t, off, 'de'), null, '„Erinnerung ausschalten“: no notice, no banner, not in the list');
    assert.equal(VS.expiryBanner(t, [key({ expires: '2026-12-01', remind: 0 })], now), '');
    const list = [key({ id: 'a', title: 'B', expires: '2026-12-14' }), key({ id: 'b', title: 'A', expires: '2026-12-01' }), key({ id: 'c', expires: '2027-06-01' }), key({ id: 'd', expires: '2026-12-10', trashed: true }), sum()];
    assert.deepEqual(VS.expiringEntries(list, now).map((e) => e.id), ['b', 'a']);
    assert.deepEqual(VS.specialList('expiring', list, now).map((e) => e.id), ['b', 'a']);
    assert.equal(VS.specialList(null, list, now), null);
    assert.equal(VS.expiryBanner(t, list, now), 'vault.apikey.banner.expired.one(count=1), vault.apikey.banner.soonAlso.one(count=1).');
    assert.equal(VS.expiryBanner(t, [list[0]], now), 'vault.apikey.banner.soon.one(count=1).');
    assert.equal(VS.expiryBanner(t, [sum()], now), '');
    assert.equal(VS.expiringSub(t, list[1], 'de', now), 'AWS · vault.apikey.env.production · vault.apikey.since(date=01.12.2026)');
  });

  it('days, quick choices, scopes, environment variables, rotation, notes with keys', () => {
    const now = day('2026-12-05');
    assert.equal(VS.today(now), '2026-12-05');
    assert.equal(VS.quickExpiry('d90', now), '2027-03-05');
    assert.equal(VS.quickExpiry('y1', now), '2027-12-05');
    assert.equal(VS.quickExpiry('never', now), '');
    assert.equal(VS.quickChoiceOf('2027-03-05', now), 'd90');
    assert.equal(VS.quickChoiceOf('', now), 'never');
    assert.equal(VS.quickChoiceOf('2027-03-06', now), null);
    assert.equal(VS.dayText('2026-12-14', 'de'), '14.12.2026');
    assert.equal(VS.isoDay('31.02.2027'), '');
    assert.deepEqual(VS.scopeList('repo, workflow  read:org'), ['repo', 'workflow', 'read:org']);
    assert.equal(VS.envAvailable({ type: 'apikey', fields: { secret: 's', envName: 'GH_TOKEN' } }), true);
    assert.equal(VS.envAvailable({ type: 'apikey', fields: { secret: 's', envName: '1 x' } }), false);
    assert.equal(VS.envAvailable({ type: 'apikey', fields: { preset: 'aws', keyId: 'id' } }), true);
    assert.equal(VS.envAvailable({ type: 'login', fields: { password: 'p' } }), false);
    const r = VS.rotated({ type: 'apikey', title: 'x', fields: { secret: 'alt', expires: '2026-12-01', remind: '0' } }, 'neu', '2027-03-05', now);
    assert.deepEqual(r.fields, { secret: 'neu', expires: '2027-03-05', remind: '0', rotated: '2026-12-05' });
    assert.equal('expires' in VS.rotated({ type: 'apikey', fields: { expires: '2026-12-01' } }, 'n', '', now).fields, false, '„Läuft nicht ab“');
    assert.deepEqual(VS.secretNotes([sum({ type: 'note', secretNotes: 2 }), sum({ type: 'note', secretNotes: 0 }), sum({ type: 'note', secretNotes: 1, trashed: true })]).length, 1);
    assert.deepEqual(VS.importChips(t, { apikeys: 2 }), ['vault.import.apikeys.other(count=2)']);
  });
});

describe('tags (plugin 1.7.0)', () => {
  // the shared cases of the plugin, the core and Android (a copy in @gatecontrol/client-core, unchanged)
  function coreDir() {
    try {
      return path.dirname(require.resolve('@gatecontrol/client-core/package.json', { paths: [ROOT] }));
    } catch {
      return path.join(ROOT, '..', 'gatecontrol-client-core');
    }
  }
  const vectors = JSON.parse(fs.readFileSync(path.join(coreDir(), 'test', 'fixtures', 'tag-vectors.json'), 'utf8'));
  const V1 = 'a'.repeat(20);
  const V2 = 'b'.repeat(20);
  const V3 = 'c'.repeat(20);
  const s = (id, vaultId, tags, extra) => ({ id, vaultId, title: id, tags, ...(extra || {}) });

  it('tag-vectors.json: version and limits', () => {
    assert.equal(vectors.version, 1);
    assert.equal(VS.MAX_TAGS, vectors.limits.maxTags);
    assert.equal(VS.MAX_TAG_CHARS, vectors.limits.maxChars);
  });

  it('tag-vectors.json: cleanTag, normalizeTags, sameTag', () => {
    for (const c of vectors.cleanTag) assert.equal(VS.cleanTag(c.in), c.out, JSON.stringify(c.in));
    for (const c of vectors.normalizeTags) assert.deepEqual(VS.normalizeTags(c.in), c.out, JSON.stringify(c.in));
    for (const c of vectors.sameTag) assert.equal(VS.tagKey(VS.cleanTag(c.a)) === VS.tagKey(VS.cleanTag(c.b)), c.same, `${c.a} / ${c.b}`);
  });

  it('tag-vectors.json: entry → draft → entry JSON (no key when empty, a later format kept and not edited)', () => {
    for (const c of vectors.entry) {
      const entry = { id: 'e'.repeat(20), vaultId: V1, data: c.in };
      const d = VS.draftFrom(entry);
      assert.equal(d.tagsRaw === undefined, c.editable, c.$comment);
      assert.equal(VS.tagsEditable(c.in), c.editable, c.$comment);
      const out = VS.draftToData(d);
      assert.equal(Object.prototype.hasOwnProperty.call(out, 'tags'), c.hasKey, c.$comment);
      assert.deepEqual(c.hasKey ? out.tags : null, c.stored, c.$comment);
      assert.deepEqual(VS.entryTags(out), c.shown, c.$comment);
      assert.equal('tags' in out.fields, false, c.$comment);
      // saved again: the same JSON (no phantom change)
      assert.deepEqual(VS.draftToData(VS.draftFrom({ ...entry, data: out })), out, c.$comment);
      assert.equal(VS.draftChanged(VS.draftFrom({ ...entry, data: out }), VS.draftFrom({ ...entry, data: out })), false, c.$comment);
    }
  });

  it('tag-vectors.json: the rename target is the cleaned name (main takes it as given)', () => {
    for (const c of vectors.retag) if (c.to !== null) assert.equal(VS.retagTarget([], c.from, c.to), VS.cleanTag(c.to), JSON.stringify(c));
  });

  it('draft: a new entry has no tags; added tags are normalised and sorted; none → no key', () => {
    const d = VS.emptyDraft('login', V1);
    assert.deepEqual(d.tags, []);
    assert.equal('tags' in VS.draftToData(d), false);
    d.tags = ['Versicherung', ' #bank', 'Bank'];
    assert.deepEqual(VS.draftToData(d).tags, ['bank', 'Versicherung']);
    assert.equal(VS.draftChanged(d, VS.emptyDraft('login', V1)), true);
  });

  it('addTag: empty, double (any spelling), full at 20', () => {
    assert.deepEqual(VS.addTag(['Bank'], ' ,'), { tags: ['Bank'], added: false, reason: 'empty' });
    assert.deepEqual(VS.addTag(['Bank'], 'BANK'), { tags: ['Bank'], added: false, reason: 'double' });
    assert.deepEqual(VS.addTag(['Bank'], '#Finanzen'), { tags: ['Bank', 'Finanzen'], added: true, reason: null });
    const full = Array.from({ length: 20 }, (_, i) => `t${i}`);
    assert.equal(VS.addTag(full, 'neu').reason, 'full');
  });

  it('tagIndex, canonicalTag, retagTarget: the spelling most entries use, merge onto it', () => {
    const list = [s('1', V1, ['Bank', 'Netzwerk']), s('2', V1, ['bank']), s('3', V2, ['Bank']), s('4', V2, [])];
    const idx = VS.tagIndex(list);
    assert.deepEqual(idx.map((x) => [x.tag, x.count, x.vaults]), [['Bank', 3, { [V1]: 2, [V2]: 1 }], ['Netzwerk', 1, { [V1]: 1 }]]);
    assert.equal(VS.canonicalTag(idx, ' bank'), 'Bank');
    assert.equal(VS.canonicalTag(idx, 'Neu'), 'Neu');
    // renaming "Netzwerk" onto "bank": the existing spelling; "Bank" written differently: as typed
    assert.equal(VS.retagTarget(idx, 'Netzwerk', 'BANK'), 'Bank');
    assert.equal(VS.retagTarget(idx, 'Bank', 'BANK'), 'BANK');
    assert.equal(VS.retagTarget(idx, 'Bank', ' , '), '');
    assert.deepEqual(VS.topTags([{ tag: 'a', key: 'a', count: 1 }, { tag: 'b', key: 'b', count: 5 }, { tag: 'c', key: 'c', count: 3 }], 2).map((x) => x.tag), ['b', 'c']);
  });

  it('tagSuggestions: the target vault first, then other vaults, then „Neuer Tag“; empty field: the 6 most used here', () => {
    const idx = VS.tagIndex([s('1', V1, ['Versicherung']), s('2', V2, ['Server', 'Verein']), s('3', V3, ['Server'])]);
    const r = VS.tagSuggestions(idx, 'ver', { vaultId: V1, taken: [] });
    assert.deepEqual(r.items.map((x) => [x.tag, x.here, x.count]), [['Versicherung', true, 1], ['Verein', false, 1], ['Server', false, 2]]);
    assert.equal(r.create, 'ver');
    assert.equal(VS.tagSuggestions(idx, 'server', { vaultId: V1 }).create, null);
    assert.deepEqual(VS.tagSuggestions(idx, 'ver', { vaultId: V1, taken: ['versicherung'] }).items.map((x) => x.tag), ['Verein', 'Server']);
    assert.deepEqual(VS.tagSuggestions(idx, '', { vaultId: V2 }).items.map((x) => x.tag), ['Server', 'Verein']);
    assert.equal(VS.tagWhere(t, { [V3]: 1, [V2]: 2 }, [{ id: V2, name: 'Haushalt', canWrite: true }, { id: V3, name: 'Eltern', canWrite: false }]), 'Haushalt 2 · Eltern 1 vault.tags.readOnlySuffix');
  });

  it('filter: one tag or „Ohne Tag“, AND with vault and search; no favourites section while a tag is chosen', () => {
    const list = [s('NAS', V1, ['Netzwerk'], { fav: true }), s('Router', V1, ['netzwerk', 'Haus']), s('Bank', V2, ['Bank']), s('Forum', V1, [])];
    const ids = (x) => x.map((e) => e.id);
    assert.deepEqual(ids(VS.filterEntries(list, { tag: 'NETZWERK' })), ['NAS', 'Router']);
    assert.deepEqual(ids(VS.filterEntries(list, { vaultId: V1, tag: 'Netzwerk', query: 'rou' })), ['Router']);
    assert.deepEqual(ids(VS.filterEntries(list, { untagged: true })), ['Forum']);
    assert.deepEqual(ids(VS.filterEntries(list, { vaultId: V2, tag: 'Netzwerk' })), []);
    assert.deepEqual(VS.sections(list, {}).map((x) => x.key), ['favorites', 'all']);
    assert.deepEqual(VS.sections(list, { tag: 'Netzwerk' }).map((x) => x.key), ['all']);
    assert.deepEqual(VS.sections(list, { untagged: true }).map((x) => x.key), ['all']);
    assert.deepEqual(VS.sections(list, { tag: ' # ' }).map((x) => x.key), ['favorites', 'all'], 'nothing left after cleaning: no filter');
    assert.equal(VS.tagFilterOn({ tag: null, untagged: false }), false);
    // the search finds tags already
    assert.deepEqual(ids(VS.filterEntries(list, { query: 'haus' })), ['Router']);
  });

  it('tagBar: counts of what the other filters leave, 0 hidden but the chosen one, top 8 + „Alle Tags …“, „Ohne Tag“', () => {
    const list = [s('1', V1, ['A', 'B']), s('2', V1, ['A']), s('3', V2, ['C']), s('4', V2, [])];
    assert.equal(VS.tagBar([s('x', V1, [])], [s('x', V1, [])], {}), null, 'no tags: no bar');
    const all = VS.tagBar(list, list, { tag: null, untagged: false });
    assert.deepEqual(all.chips.map((c) => [c.tag, c.count, c.on]), [['A', 2, false], ['B', 1, false], ['C', 1, false]]);
    assert.equal(all.none, 1);
    assert.equal(all.more, false);
    // vault V1 chosen, tag C kept with 0
    const v1 = VS.tagBar(list, list.filter((e) => e.vaultId === V1), { tag: 'c' });
    assert.deepEqual(v1.chips.map((c) => [c.tag, c.count, c.on]), [['A', 2, false], ['B', 1, false], ['C', 0, true]]);
    assert.equal(v1.none, null, 'no untagged entry here and „Ohne Tag“ not chosen');
    assert.equal(VS.tagBar(list, [], { untagged: true }).none, 0);
    const many = Array.from({ length: 10 }, (_, i) => s(`m${i}`, V1, [`T${i}`, ...(i < 3 ? ['Oft'] : [])]));
    const bar = VS.tagBar(many, many, { tag: 'T9' });
    assert.equal(bar.more, true);
    assert.equal(bar.all.length, 11);
    assert.equal(bar.chips.length, 9, '8 most used + the chosen one');
    assert.ok(bar.chips.some((c) => c.tag === 'T9' && c.on));
    assert.deepEqual(VS.rowTags(['A', 'B', 'C', 'D'], { tag: 'b' }), { shown: [{ tag: 'A', hit: false }, { tag: 'B', hit: true }], more: 2, title: 'A, B, C, D' });
  });

  it('retagInfo / retagDone / tagEmptyText / importTagKey: the dialog, the toast, the empty list, the import switch', () => {
    const vaults = [
      { id: V1, name: 'Persönlich', personal: true, canWrite: true, members: [{ userId: 3 }] },
      { id: V2, name: 'Haushalt', personal: false, canWrite: true, members: [{ userId: 3 }, { userId: 2 }, { userId: 4 }] },
      { id: V3, name: 'Eltern', personal: false, canWrite: false, members: [{ userId: 3 }, { userId: 2 }] },
    ];
    const one = VS.retagInfo(t, { ok: true, count: 1, byVault: { [V2]: 1 }, kept: { [V3]: 1 }, locked: 0, merge: false }, { rename: true, tag: 'Streaming', target: 'Filme', vaults });
    assert.equal(one.main, 'vault.tags.changeIn.one(vault=Haushalt,count=1) (vault.tags.sharedWith.other(count=2)).');
    assert.deepEqual(one.more, ['vault.tags.keptRo.one(vault=Eltern,tag=Streaming,count=1)', 'vault.tags.historyNote']);
    assert.equal(one.merge, 'vault.tags.mergeHint');
    const two = VS.retagInfo(t, { count: 3, byVault: { [V1]: 2, [V2]: 1 }, kept: {}, locked: 1, merge: true }, { rename: false, tag: 'Bank', vaults });
    assert.equal(two.main, 'vault.tags.dropN.other(count=3): vault.tags.vaultCount(vault=Persönlich,count=2) · vault.tags.vaultCount(vault=Haushalt,count=1) (vault.tags.sharedWith.other(count=2)).');
    const order = VS.retagInfo(t, { count: 3, byVault: { [V2]: 1, [V1]: 2 } }, { rename: true, vaults });
    assert.match(order.main, /Persönlich.*Haushalt/, 'in the order of the page');
    assert.deepEqual(two.more, ['vault.tags.dropKeep', 'vault.tags.keptLocked.one(tag=Bank,count=1)', 'vault.tags.historyNote']);
    assert.equal(two.merge, null);
    assert.equal(VS.retagInfo(t, { count: 0, byVault: {}, kept: {} }, { vaults }).main, 'vault.tags.nothing');
    assert.equal(VS.retagInfo(t, { count: 1, byVault: { [V1]: 1 }, merge: true }, { rename: true, target: 'Bank', vaults }).merge, 'vault.tags.mergeNow(tag=Bank)');
    assert.deepEqual(VS.retagDone(t, { saved: 2, queued: 1, failed: 0 }, true), { text: 'vault.tags.renamed.other(count=3) vault.tags.queued.one(count=1)', error: false });
    assert.deepEqual(VS.retagDone(t, { saved: 1, queued: 0, failed: 2 }, false), { text: 'vault.tags.removed.one(count=1) vault.tags.failed.other(count=2)', error: true });
    assert.equal(VS.tagEmptyText(t, { tag: 'Bank' }, 'Haushalt'), 'vault.tags.emptyTagIn(tag=Bank,vault=Haushalt)');
    assert.equal(VS.tagEmptyText(t, { untagged: true }, null), 'vault.tags.emptyNone');
    assert.equal(VS.importTagKey(['groups']), 'vault.import.take.groups');
    assert.equal(VS.importTagKey(['folders', 'collections']), 'vault.import.take.mixed');
    assert.equal(VS.importTagKey([]), null);
    assert.equal(VS.sharedWith(vaults[0]), 0);
  });
});

describe('vault-state: changed while the form was open', () => {
  it('moved to another vault meanwhile: both names, never hidden; a password only on request', () => {
    const r = { parts: ['vaultId', 'fields.password'], entry: { vaultId: 'b', data: { type: 'login', fields: { password: 'x' } } } };
    const rows = VS.changedRows(r, { type: 'login', fields: { password: 'y' } }, (k) => `T ${k}`, { vaultId: 'a', vaultName: (id) => ({ a: 'Persönlich', b: 'Familie' }[id]) });
    assert.deepEqual(rows.map((x) => [x.part, x.label, x.theirs, x.mine, x.secret]), [['vaultId', 'T vault.field.vault', 'Familie', 'Persönlich', false], ['fields.password', 'T vault.field.password', 'x', 'y', true]]);
  });
});
