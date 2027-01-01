'use strict';

// Every channel of the main process belongs to a window of the app (core ipc/sender.js guardIpc): none is registered
// without it, and the Vault's quick search may call only what its page needs.

const { it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const main = path.join(__dirname, '..', 'src', 'main');
const read = (f) => fs.readFileSync(path.join(main, f), 'utf8').replace(/^\s*(?:\*|\/\/|\/\*).*$/gm, '');

it('no channel is registered without guardIpc', () => {
  const bad = [];
  for (const f of fs.readdirSync(main, { recursive: true }).map(String).filter((x) => x.endsWith('.js') && !x.includes('preload'))) {
    const s = read(f);
    for (const m of s.matchAll(/\b(\w*[iI]pc\w*)\.(handle|handleOnce|on|once|addListener)\(/g)) {
      if (!new RegExp(`\\b(?:const|let)\\s+${m[1]}\\s*=\\s*guardIpc\\(`).test(s)) bad.push(`${f}: ${m[0]}`);
    }
  }
  assert.deepEqual(bad, []);
});

it('the quick search: exactly the channels its preload calls', () => {
  const asked = [...read('vault-quick-preload.js').matchAll(/\binvoke\('([^']+)'/g)].map((m) => m[1]).filter((c) => !c.startsWith('vault-quick:')).sort();
  const named = /const CHANNELS = new Set\(\[([^\]]*)\]\)/.exec(read('vault-quick.js'))[1].match(/[a-z-]+:[A-Za-z-]+/g).sort();
  assert.deepEqual(named, asked);
});
