'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createStartGuard } = require('../src/main/start-guard');

const log = { info() {}, warn() {}, error() {} };
function setup({ m = new Map(), free = async () => 'free', ask = null } = {}) {
  const seen = [];
  const store = { get: (k) => m.get(k), set: (k, v) => m.set(k, v), delete: (k) => m.delete(k) };
  const guard = createStartGuard({
    store, log, stepMs: 20, mustMs: 20, freeMs: 20,
    free: () => { seen.push('free'); return free(); },
    ...(ask ? { ask: (err) => { seen.push('ask'); return ask(err); } } : {}),
    tell: ({ err, internet }) => seen.push(`${err.message}: ${internet}`),
    end: () => seen.push('end'),
  });
  return { m, seen, guard };
}
const never = () => new Promise(() => {});

describe('the start until the window is there', () => {
  it('blocks at once; a start that did not get to the window makes the next one wait, and only that one', () => {
    const m = new Map();
    const start = () => setup({ m }).guard;
    const good = start();
    assert.equal(good.blocksNow(), true);
    good.over();
    assert.equal(start().blocksNow(), true); // … and is cut off: power failure, shutdown, crash
    assert.equal(start().blocksNow(), false);
    assert.equal(start().blocksNow(), true);
  });

  it('a step that fails or hangs does not keep the window away; one that is needed ends the start', async () => {
    const { guard } = setup();
    assert.deepEqual([await guard.step('a', async () => {}), await guard.step('b', async () => { throw new Error('x'); }), await guard.step('c', never)], ['ok', 'failed', 'late']);
    assert.equal(await guard.must('a', async () => 7), 7);
    await assert.rejects(guard.must('services', async () => { throw new Error('x'); }), /services: x/);
    await assert.rejects(guard.must('services', never), /services: keine Antwort/);
  });

  it('failed: the block is lifted, then it is said, then the end – once', async () => {
    const s = setup();
    await Promise.all([s.guard.fail(new Error('a')), s.guard.fail(new Error('b'))]);
    assert.deepEqual(s.seen, ['free', 'a: free', 'end']);
    for (const [free, internet] of [[async () => 'required', 'required'], [async () => { throw new Error('netsh'); }, 'unknown'], [never, 'unknown']]) {
      const t = setup({ free });
      await t.guard.fail(new Error('a'));
      assert.deepEqual(t.seen, ['free', `a: ${internet}`, 'end']);
    }
  });

  it('something is blocked: the person decides, and nothing is lifted without them', async () => {
    for (const answer of ['free', 'kept']) {
      const s = setup({ ask: async () => answer });
      await s.guard.fail(new Error('a'));
      assert.deepEqual(s.seen, ['ask', 'end']);
    }
    for (const ask of [async () => null, async () => { throw new Error('no window'); }]) {
      const s = setup({ ask });
      await s.guard.fail(new Error('a'));
      assert.deepEqual(s.seen, ['ask', 'free', 'a: free', 'end']);
    }
  });

  it('once the window is there an error does not end the app', async () => {
    const s = setup();
    s.guard.blocksNow();
    s.guard.over();
    await s.guard.fail(new Error('a'));
    assert.deepEqual([s.seen, s.m.size], [[], 0]);
  });
});
