'use strict';

// A new key of a vault (renderer/vault-key-view.js): what the bar says, that nothing is ticked beforehand, and that no
// answer goes out before every box was ticked — with a small fake DOM.

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const KV = require('../src/renderer/vault-key-view.js');
const de = require('../src/i18n/de.json');

const t = (key, params = {}) => {
  const v = key.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), de);
  assert.equal(typeof v, 'string', key);
  return v.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => String(params[k]));
};

function node(tag) {
  const n = {
    tag, attrs: {}, children: [], on: {}, textContent: '', disabled: false, checked: false, hidden: false, value: '', isConnected: true,
    setAttribute: (k, v) => { n.attrs[k] = v; },
    addEventListener: (ev, fn) => { (n.on[ev] = n.on[ev] || []).push(fn); },
    appendChild: (c) => { n.children.push(c); return c; },
    remove() { n.isConnected = false; },
    focus() {},
    get id() { return n.attrs.id; },
    all: () => [n, ...n.children.flatMap((c) => c.all())],
    find: (tagName) => n.all().filter((x) => x.tag === tagName),
    fire: async (ev, e = {}) => { for (const fn of n.on[ev] || []) await fn({ target: n, ...e }); },
  };
  return n;
}

describe('a new key of a vault (vault-key-view.js)', () => {
  let host;
  let view;
  beforeEach(() => {
    global.document = { createElement: node, createElementNS: (_ns, tag) => node(tag), addEventListener() {}, removeEventListener() {}, activeElement: null };
    host = node('div');
    view = KV.create({ t, host, errorText: (r) => `Fehler ${r.code}` });
  });
  afterEach(() => { delete global.document; });

  const scrim = () => host.children.filter((x) => x.isConnected).at(-1);
  const boxes = () => scrim().find('input').filter((i) => i.attrs.type === 'checkbox');
  const btn = (id) => scrim().find('button').find((b) => b.attrs['data-act'] === id);
  const tick = (b, on = true) => { b.checked = on; return b.fire('change'); };

  it('the bar: a question, „Niemand war es“, members to compare, nothing', () => {
    assert.equal(KV.bar({ check: null }, 'Familie', t), null);
    assert.equal(KV.bar({ check: 'key' }, 'Familie', t).text, 'Der Tresor „Familie“ hat einen neuen Schlüssel. Bitte kurz prüfen.');
    assert.deepEqual([KV.bar({ check: 'key', denied: true }, 'Familie', t).kind, KV.bar({ check: 'members' }, 'Familie', t).button], ['denied', 'Vergleichen']);
    assert.equal(view.bar({ check: null }, 'Familie', () => {}), null);
  });

  it('the question: nothing ticked, accepted only after the box; „Niemand war es“ without it', async () => {
    const sent = [];
    const confirm = async (x) => { sent.push(x); return { ok: true }; };
    view.question({ name: 'Familie', check: { code: 'abc', denied: false }, waits: true, confirm });
    assert.deepEqual(boxes().map((b) => [b.checked, 'checked' in b.attrs]), [[false, false]]);
    assert.equal(btn('ok').disabled, true);
    await btn('ok').fire('click');
    assert.deepEqual(sent, []);
    await tick(boxes()[0]);
    assert.equal(btn('ok').disabled, false);
    await tick(boxes()[0], false);
    assert.equal(btn('ok').disabled, true);
    await tick(boxes()[0]);
    await btn('ok').fire('click');
    view.question({ name: 'Familie', check: { code: 'abc', denied: false }, confirm });
    await btn('deny').fire('click');
    assert.deepEqual(sent, [{ code: 'abc', deny: false }, { code: 'abc', deny: true }]);
    assert.equal(scrim(), undefined);
    view.question({ name: 'Familie', check: { code: 'abc', denied: true }, confirm });
    assert.equal(btn('deny'), undefined);
    await btn('later').fire('click');
    assert.equal(sent.length, 2);
  });

  it('an earlier key after a backup, and the own vault: words of their own, nothing ticked beforehand', async () => {
    const all = () => scrim().all().map((n) => n.textContent || '');
    const has = (x) => all().some((v) => v.includes(x));
    assert.match(KV.bar({ check: 'key', checkKind: 'earlier' }, 'Familie', t).text, /wieder einen früheren Schlüssel\. Bitte/);
    assert.match(KV.bar({ check: 'key', checkKind: 'earlier', denied: true }, 'Familie', t).text, /niemand weiß warum/);
    assert.match(KV.bar({ check: 'key', checkKind: 'personal' }, 'Privat', t).text, /nicht mehr gemerkt/);
    const ask = (kind, waits, entries) => view.question({ name: 'Familie', check: { code: 'c', kind, entries }, waits, confirm: async (x) => { said.push(x); return { ok: true }; } });
    const said = [];
    ask('earlier', true);
    assert.deepEqual([boxes().map((b) => b.checked), has('Sieh danach nach, wer Mitglied ist.'), has('Ein Gerät, das du entfernt hast'), !!btn('deny')], [[false], true, false, true]);
    ask('earlier', false);
    assert.deepEqual([has('Sieh danach nach, wer Mitglied ist.'), has('Ein Gerät, das du entfernt hast'), has('welche Geräte freigegeben sind')], [false, true, true]);
    ask('personal', true, { total: 3, opens: 3 });
    assert.deepEqual([has('Nur du hast diesen Tresor'), has('Dieser Schlüssel öffnet alle Einträge'), has('Frag'), !!btn('deny'), boxes()[0].checked], [true, true, false, false, false]);
    ask('personal', true, { total: 0, opens: 0 });
    assert.deepEqual([has('Dieser Tresor ist leer'), has('Ich hatte hier noch keine Einträge'), has('Meine Einträge sind da'), btn('ok').disabled], [true, true, false, true]);
    ask('personal', true, { total: 3, opens: 2, titles: ['Bank', 'Router'], seen: 'x' });
    assert.deepEqual([has('Der Schlüssel öffnet 2 von 3 Einträgen') && has('1 Eintrag lässt sich nicht öffnen'), has('Bank'), has('Router'), has('Das sind meine Einträge'), btn('ok').disabled, !!btn('deny'), boxes()[0].checked], [true, true, true, true, true, false, false]);
    await tick(boxes()[0]);
    await btn('ok').fire('click');
    assert.deepEqual(said, [{ code: 'c', deny: false, entries: 'x' }]);
    ask('personal', true, { total: 3, opens: 0 });
    assert.deepEqual([has('passt nicht zu deinen Einträgen'), boxes().length, !!btn('ok'), !!btn('deny'), !!btn('later')], [true, 0, false, false, true]);
  });

  it('the members: every number compared first; a changed one is told', async () => {
    const sent = [];
    const members = [{ userId: 2, name: 'Alex', safetyNumber: '1 2' }, { userId: 3, name: 'Robin', safetyNumber: '3 4', changed: true }];
    view.members({ name: 'Familie', members, confirm: async (x) => { sent.push(x); return { ok: false, code: 'safety' }; } });
    const other = scrim().all().map((n) => n.textContent).filter((v) => /^Diese Nummer ist eine andere/.test(v || ''));
    assert.ok(other.includes('Diese Nummer ist eine andere als beim letzten Vergleich. Frag Robin, ob Vault neu eingerichtet wurde.'));
    assert.ok(!other.some((v) => v.includes('Alex')));
    assert.deepEqual(boxes().map((b) => b.checked), [false, false]);
    await tick(boxes()[0]);
    await btn('ok').fire('click');
    assert.deepEqual(sent, []);
    await tick(boxes()[1]);
    await btn('ok').fire('click');
    assert.deepEqual(sent, [[{ userId: 2, safetyNumber: '1 2' }, { userId: 3, safetyNumber: '3 4' }]]);
    assert.ok(scrim().all().some((n) => n.textContent === 'Fehler safety'));
  });

  it('a new key in Drive: devices and recovery key; another device in between is asked about again, nothing ticked', async () => {
    const check = { devices: [{ deviceId: 'a', name: 'Kims Handy', safetyNumber: '1 2 3 4' }], recovery: true };
    const key = Array(14).fill('ABCD').join('-');
    assert.equal(KV.devicesReady(check, new Set(['a']), { text: key.slice(5) }), false);
    assert.equal(KV.devicesReady(check, new Set(['a']), { text: key }), true);
    assert.equal(KV.devicesReady(check, new Set(), { fresh: true }), false);
    const calls = [];
    let n = 0;
    let done = null;
    view.devices({
      name: 'Dokumente', check,
      recover: async (text) => { calls.push(['recover', text]); return { ok: true }; },
      rotate: async (o) => {
        calls.push(['rotate', o.devices.map((d) => d.deviceId), o.newRecovery]);
        return ++n === 1 ? { ok: false, code: 'vault_devices_check', check: { devices: [...check.devices, { deviceId: 'b', name: '', safetyNumber: '5 6' }], recovery: false } } : { ok: true };
      },
      done: (r) => { done = r; },
    });
    assert.ok(scrim().all().some((n) => n.textContent.includes('in den Drive-Einstellungen bei „Sicherheitszahl“')), 'where to find it there');
    await tick(boxes()[0]);
    assert.equal(btn('ok').disabled, true);
    const input = scrim().find('input').find((i) => i.attrs.type === 'text');
    input.value = key;
    await input.fire('input');
    await btn('ok').fire('click');
    assert.deepEqual(boxes().map((b) => b.checked), [false, false]);
    assert.equal(btn('ok').disabled, true);
    for (const b of boxes()) await tick(b);
    await btn('ok').fire('click');
    assert.deepEqual(calls, [['recover', key], ['rotate', ['a'], false], ['rotate', ['a', 'b'], false]]);
    assert.deepEqual(done, { ok: true });
  });

  it('a vault missing on the server, and an account it does not know: the copy goes only after its own box', async () => {
    assert.equal(view.lostBar({ lost: { ended: false, taking: false } }, 'Familie', () => {}).attrs['data-lost'], 'missing');
    assert.equal(view.lostBar({ lost: { ended: true, taking: false } }, 'Familie', () => {}).attrs['data-lost'], 'ended');
    const calls = [];
    const take = async () => { calls.push('take'); return { ok: false, code: 'network' }; };
    const remove = async () => { calls.push('remove'); return { ok: true }; };
    view.lost({ name: 'Familie', count: 14, lost: { ended: false, unsent: 2 }, take, remove });
    assert.ok(scrim().all().some((n) => n.textContent.includes('2 Änderungen hatte der Server noch nicht bekommen')));
    await btn('ok').fire('click');
    assert.ok(scrim().all().some((n) => n.textContent === 'Fehler network'), 'stays open');
    await btn('remove').fire('click');
    assert.deepEqual(boxes().map((b) => b.checked), [false]);
    assert.equal(btn('ok').disabled, true);
    await btn('ok').fire('click');
    assert.deepEqual(calls, ['take']);
    await tick(boxes()[0]);
    await btn('ok').fire('click');
    assert.deepEqual(calls, ['take', 'remove']);
    view.account({ gone: 'other', count: 1, restore: take, remove });
    assert.equal(btn('ok'), undefined);
    await btn('save').fire('click');
    assert.equal(btn('ok').disabled, true, 'a password first');
    await btn('later').fire('click');
    assert.ok(btn('save'), 'back where it was');
    await btn('remove').fire('click');
    await btn('ok').fire('click');
    assert.deepEqual(calls, ['take', 'remove']);
    await btn('later').fire('click');
    view.account({ gone: 'none', count: 1, restore: async (pw) => { calls.push('restore', pw); return { ok: true }; }, remove });
    await btn('ok').fire('click');
    assert.deepEqual(calls, ['take', 'remove'], 'the password first');
    const pw = scrim().find('input').find((i) => i.attrs.type === 'password');
    pw.value = 'geheim';
    await pw.fire('input');
    await btn('ok').fire('click');
    assert.deepEqual(calls, ['take', 'remove', 'restore', 'geheim']);
  });

  it('a phone in a notebook does not show its number yet: nothing to tick, only „Später“', () => {
    const check = { devices: [{ deviceId: 'a', name: 'Kims Handy', platform: 'android', safetyNumber: '1 2 3 4' }, { deviceId: 'b', name: 'Büro-PC', platform: 'windows', safetyNumber: '5 6 7 8' }], recovery: true };
    view.devices({ name: 'Versicherungen', check, notes: true, recover: async () => { throw new Error('no'); }, rotate: async () => { throw new Error('no'); }, done() {} });
    assert.equal(btn('ok'), undefined);
    assert.equal(btn('later').textContent, 'Später');
    assert.equal(boxes().length, 1);
    assert.ok(scrim().all().some((n) => n.textContent.includes('zeigt ihre Nummer für Notizen noch nicht')));
    // in Drive the phone shows it: as before
    view.devices({ name: 'Dokumente', check, recover: async () => ({ ok: true }), rotate: async () => ({ ok: true }), done() {} });
    assert.deepEqual([boxes().length, btn('ok').disabled], [2, true]);
  });
});
