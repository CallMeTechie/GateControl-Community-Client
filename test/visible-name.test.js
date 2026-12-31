'use strict';

// Names of files from others as the pages show them (src/renderer/visible-name.js): the same characters as the core
// leaves out when it saves (utils/foreign-file.js), loaded before the pages that use it.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { visible } = require('../src/renderer/visible-name');
const CS = require('../src/renderer/chat-state');

const ROOT = path.join(__dirname, '..');

function coreDir() {
  try { return path.dirname(require.resolve('@gatecontrol/client-core/package.json', { paths: [ROOT] })); } catch { /* not installed */ }
  return [path.join(ROOT, '.core'), path.join(ROOT, '..', 'gatecontrol-client-core')].find((d) => fs.existsSync(d)) || null;
}

describe('visible-name', () => {
  it('shows what is hidden, leaves other scripts and emoji alone', () => {
    for (const c of ['\u202a', '\u202b', '\u202c', '\u202d', '\u202e', '\u2066', '\u2067', '\u2068', '\u2069', '\u200e', '\u200f', '\u061c', '\u200b']) {
      assert.equal(visible(`Foto${c}gpj.pdf`), 'Foto\ufffdgpj.pdf');
    }
    for (const n of ['Größe – 5 €.pdf', 'می\u200cخواهم.pdf', '👨\u200d👩\u200d👧 ❤\ufe0f.jpg', '']) assert.equal(visible(n), n);
    assert.equal(visible(null), null);
  });

  it('is the core\'s set, character by character', (t) => {
    const dir = coreDir();
    if (!dir) { t.skip('no core here'); return; }
    const core = require(path.join(dir, 'src', 'utils', 'foreign-file.js'));
    for (let cp = 0; cp <= 0xe01ff; cp++) {
      if (cp === 0x30000) cp = 0xe0000; // nothing hidden in between
      const s = `a${String.fromCodePoint(cp)}b`;
      if (visible(s) !== core.visibleName(s)) assert.fail(`U+${cp.toString(16)}`);
    }
    const flag = '🏴\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}';
    assert.deepEqual([visible(flag), core.visibleName(flag)], [flag, flag]);
  });

  it('the name of a chat file goes through it everywhere', () => {
    assert.equal(CS.fileName({ meta: { fileName: 'Foto\u202egpj.pdf' } }), 'Foto\ufffdgpj.pdf');
    assert.equal(CS.fileName({ meta: {} }), null);
    assert.equal(CS.fileName(null), null);
    const read = (f) => fs.readFileSync(path.join(ROOT, 'src', 'renderer', f), 'utf8');
    assert.doesNotMatch(read('chat-view.js'), /meta\.fileName/);
    const html = read('index.html');
    assert.ok(html.indexOf('visible-name.js') > 0 && html.indexOf('visible-name.js') < html.indexOf('chat-state.js'));
  });
});
