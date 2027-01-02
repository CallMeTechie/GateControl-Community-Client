'use strict';

// The kill switch: the setting is what the person wants, `blocking` what is so (src/main/killswitch-setting.js).

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { switchKillSwitch, liftKillSwitch } = require('../src/main/killswitch-setting');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const log = { error() {} };
const KEY = 'tunnel.killSwitch';

/** `after`: whether the firewall blocks after an order that failed; null: it works. */
function setup({ wanted = false, enabled = false, after = null } = {}) {
  const data = { [KEY]: wanted };
  const sets = [];
  const calls = [];
  const order = (name, to) => async () => {
    calls.push(name);
    killSwitch.enabled = after === null ? to : after;
    if (after !== null) throw new Error('netsh');
  };
  const killSwitch = { enabled, enable: order('enable', true), disable: order('disable', false) };
  const store = { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => { sets.push(v); data[k] = v; } };
  return { killSwitch, store, log, calls, sets, wanted: () => data[KEY] };
}

describe('the person turns the kill switch on or off', () => {
  it('it works: the setting is what the person wants', async () => {
    const on = setup();
    assert.deepEqual(await switchKillSwitch({ ...on, enabled: true }), { failed: false, wanted: true, blocking: true, notice: null });
    const off = setup({ wanted: true, enabled: true });
    assert.deepEqual(await switchKillSwitch({ ...off, enabled: false }), { failed: false, wanted: false, blocking: false, notice: null });
  });

  it('the other edition of GateControl blocks on: that is said when it is off here, and only then', async () => {
    for (const [why, enabled, text] of [['other_blocks', false, 'ui.killswitch.otherBlocks'], ['other_blocks', true, null], ['windows', false, null], [null, false, null]]) {
      const s = setup({ wanted: !enabled, enabled: !enabled });
      s.killSwitch.why = why;
      assert.equal((await switchKillSwitch({ ...s, enabled })).notice, text, `${why} ${enabled}`);
    }
    const s = setup({ wanted: true, enabled: true });
    s.killSwitch.why = 'other_blocks';
    assert.deepEqual(await liftKillSwitch(s), { failed: false, blocking: false, notice: 'ui.killswitch.otherBlocks' });
    s.killSwitch.disable = async () => { throw new Error('netsh'); };
    s.killSwitch.enabled = true;
    assert.equal((await liftKillSwitch(s)).notice, 'ui.killswitch.offFailedBlocking');
  });

  it('the settings file is held: „on“ changes nothing and says so, „off“ works', async () => {
    const held = { set() { throw new Error('EPERM'); } };
    const on = setup();
    on.store.sure = held;
    assert.deepEqual(await switchKillSwitch({ ...on, enabled: true }), { failed: true, wanted: false, blocking: false, notice: 'ui.killswitch.onFailedOpen' });
    assert.deepEqual([on.calls, on.wanted()], [[], false]);
    const off = setup({ wanted: true, enabled: true });
    off.store.sure = held;
    assert.equal((await switchKillSwitch({ ...off, enabled: false })).blocking, false);
    assert.equal(off.wanted(), false);
  });

  it('the setting changes before the firewall does: a connect under way asks for it', async () => {
    for (const enabled of [true, false]) {
      const s = setup({ wanted: !enabled, enabled: !enabled });
      let seen = null;
      const order = async () => { seen = s.wanted(); s.killSwitch.enabled = enabled; };
      s.killSwitch.enable = order; s.killSwitch.disable = order;
      await switchKillSwitch({ ...s, enabled });
      assert.deepEqual([seen, s.sets], [enabled, [enabled]]);
    }
  });

  it('switched again while it fails: the newer wish stays', async () => {
    for (const enabled of [true, false]) {
      const s = setup({ wanted: !enabled, enabled: !enabled });
      const order = async () => { s.store.set(KEY, !enabled); s.killSwitch.enabled = enabled; throw new Error('netsh'); };
      s.killSwitch.enable = order; s.killSwitch.disable = order;
      await switchKillSwitch({ ...s, enabled });
      assert.equal(s.wanted(), !enabled);
    }
  });

  it('off did not work completely: the setting follows what is so', async () => {
    const open = setup({ wanted: true, enabled: true, after: false });
    assert.deepEqual(await switchKillSwitch({ ...open, enabled: false }), { failed: true, wanted: false, blocking: false, notice: 'ui.killswitch.offFailedOpen' });
    const blocked = setup({ wanted: true, enabled: true, after: true });
    assert.deepEqual(await switchKillSwitch({ ...blocked, enabled: false }), { failed: true, wanted: true, blocking: true, notice: 'ui.killswitch.offFailedBlocking' });
  });

  it('on did not work: on when it blocks all the same; else as before, or kept for the next connect', async () => {
    assert.deepEqual(await switchKillSwitch({ ...setup({ after: true }), enabled: true }), { failed: true, wanted: true, blocking: true, notice: 'ui.killswitch.onFailedBlocking' });
    assert.deepEqual(await switchKillSwitch({ ...setup({ after: false }), enabled: true }), { failed: true, wanted: false, blocking: false, notice: 'ui.killswitch.onFailedOpen' });
    assert.equal((await switchKillSwitch({ ...setup({ after: false }), enabled: true, keepWish: true })).wanted, true);
    assert.equal((await switchKillSwitch({ ...setup({ wanted: true, after: false }), enabled: true })).wanted, true);
  });

  it('without a tunnel only the setting', async () => {
    const s = setup();
    assert.deepEqual(await switchKillSwitch({ ...s, enabled: true, enable: null }), { failed: false, wanted: true, blocking: false, notice: null });
    assert.deepEqual(s.calls, []);
  });
});

describe('the app lifts the block for a while', () => {
  it('the setting is never touched, also after an error', async () => {
    for (const after of [null, true, false]) {
      const s = setup({ wanted: true, enabled: true, after });
      const r = await liftKillSwitch(s);
      assert.deepEqual([r.failed, r.blocking, s.wanted(), s.sets], [after !== null, after === true, true, []]);
      assert.equal(r.notice, after === null ? null : `ui.killswitch.offFailed${after ? 'Blocking' : 'Open'}`);
    }
  });

  it('main.js: only the switch of the person and the policy change the setting', () => {
    const main = read('src', 'main', 'main.js');
    assert.doesNotMatch(main, /store\.set\('tunnel\.killSwitch'/);
    const body = (name) => main.slice(main.indexOf(`async function ${name}(`), main.indexOf('\n}\n', main.indexOf(`async function ${name}(`)));
    assert.match(body('takeTunnelDown'), /\['kill switch', async \(\) => \{ ks = await liftKillSwitch\(/, 'always, not only when it counts as on');
    assert.match(body('toggleKillSwitch'), /await switchKillSwitch\(/);
    assert.match(main, /blocking: killSwitch(?:Svc)?\?\.enabled === true/);
  });

  it('every text there is in de and en', () => {
    for (const l of ['de', 'en']) {
      const texts = JSON.parse(read('src', 'i18n', `${l}.json`)).ui.killswitch;
      for (const k of ['idle', 'still', 'offFailedBlocking', 'offFailedOpen', 'onFailedBlocking', 'onFailedOpen']) assert.ok(texts[k], `${l} ${k}`);
    }
  });
});
