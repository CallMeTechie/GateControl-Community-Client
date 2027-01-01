'use strict';

// Connecting without the person (at the start, „immer verbunden“): quiet while there is no network yet, one sentence after a
// while, and it goes on until it is connected or somebody disconnects.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createAutoConnect, QUIET, PAUSE_MS, LATER_MS } = require('../src/main/start-connect');

const log = { info() {}, warn() {} };

/** `works(n)`: does attempt n connect? `during(n)`: what happens meanwhile. */
function setup({ works = () => false, during = () => {}, pause = () => {} } = {}) {
  const flow = { up: false, busy: false, stops: 0 };
  const s = { flow, said: [], slept: [], attempts: 0, active: [] };
  s.auto = createAutoConnect({
    flow, log,
    connect: async () => {
      s.attempts += 1;
      flow.busy = true;
      await during(s.attempts, s);
      flow.busy = false;
      if (works(s.attempts)) { flow.up = true; return true; }
      s.said.push(s.auto.quiet ? 'quiet' : 'said');
      return false;
    },
    sleep: async (ms) => { s.slept.push(ms); s.active.push(s.auto.active); await pause(s.slept.length, s); },
  });
  return s;
}

describe('connecting without the person', () => {
  it('quiet, said once at the fifth time, then rarely and quiet again until it works', async () => {
    const s = setup({ works: (n) => n === 9 });
    await s.auto.run();
    assert.deepEqual(s.said, ['quiet', 'quiet', 'quiet', 'quiet', 'said', 'quiet', 'quiet', 'quiet']);
    assert.deepEqual(s.slept, [...Array(QUIET - 1).fill(PAUSE_MS), ...Array(4).fill(LATER_MS)]);
    assert.ok(s.active.every(Boolean), 'the window says that it connects, also in between');
    assert.deepEqual([s.auto.active, s.auto.quiet], [false, false]);
  });

  it('somebody disconnects, in an attempt or in between: no more', async () => {
    const a = setup({ during: (n, s) => { if (n === 2) s.flow.stops += 1; } });
    await a.auto.run();
    assert.deepEqual([a.attempts, a.slept.length], [2, 1]);
    let inPause;
    const b = setup({ pause: (n, s) => { s.flow.stops += 1; inPause = s.auto.active; } });
    await b.auto.run();
    assert.deepEqual([b.attempts, inPause], [1, false]);
  });

  it('connected by hand in between: no more', async () => {
    const s = setup({ pause: (n, x) => { x.flow.up = true; } });
    await s.auto.run();
    assert.equal(s.attempts, 1);
  });

  it('by hand while it is trying: what comes of it is said', async () => {
    const s = setup({ during: (n, x) => { if (n === 2) x.auto.byHand(); }, works: (n) => n === 4 });
    await s.auto.run();
    assert.deepEqual(s.said, ['quiet', 'said', 'quiet']);
  });

  it('once at a time; after a disconnect a new one counts, also while the old one still waits', async () => {
    let wake;
    const s = setup({ works: (n) => n === 2, pause: () => new Promise((r) => { wake = r; }) });
    const old = s.auto.run();
    while (!wake) await new Promise((r) => { setImmediate(r); });
    await s.auto.run();
    assert.equal(s.attempts, 1);
    s.flow.stops += 1;
    await s.auto.run();
    assert.deepEqual([s.attempts, s.flow.up], [2, true]);
    wake();
    await old;
    assert.equal(s.attempts, 2);
  });
});
