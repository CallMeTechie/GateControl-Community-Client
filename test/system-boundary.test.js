'use strict';

// What needs administrator rights goes through the core's src/system (system.names, system.gatedrop, …). This test turns red
// when the app loads a module behind it directly, changes firewall, routes or name resolution itself, or starts programs in
// a place that is not listed.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = path.join(__dirname, '..', 'src');

// Start programs, but change nothing for the whole PC.
const STARTS_PROGRAMS = ['main/main.js'];

const CLASSES = ['DnsPolicy', 'GateDropFirewall', 'KillSwitch', 'MediaLanRoute', 'RdpAllow', 'RdpSessionFirewall', 'Updater', 'WindowsRdpInfo', 'WireGuardService'];
const MODULES = /client-core\/src\/(?:system\/[\w-]+|services\/(?:dns-policy|gatedrop-firewall|killswitch|rdp-allow|rdp-session-firewall|updater|windows-rdp-info|wireguard-native))\b(?!-)/g;
const CHANGES = /\b(?:advfirewall|netsh)\b|Net(?:Firewall|Route|IPAddress)|DnsClient/;

const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith('.js') ? [path.join(dir, e.name)] : []));
const all = files(SRC).map((f) => ({ name: path.relative(SRC, f).split(path.sep).join('/'), text: code(fs.readFileSync(f, 'utf8')) }));
const main = all.filter((f) => !f.name.startsWith('renderer/'));

describe('what needs administrator rights goes through src/system of the core', () => {
  it('the app makes none of it itself', () => {
    const made = new Set(main.flatMap((f) => [...f.text.matchAll(/\bnew (?:core\.)?(\w+)\(/g)].map((m) => m[1].replace(/Svc$/, ''))).filter((c) => CLASSES.includes(c)));
    assert.deepEqual([...made], []);
    assert.deepEqual([...new Set(main.flatMap((f) => [...f.text.matchAll(MODULES)].map((m) => m[0].replace('client-core/src/', ''))))], []);
  });

  it('no command of its own for firewall, routes or name resolution', () => {
    assert.deepEqual(main.filter((f) => CHANGES.test(f.text)).map((f) => f.name), []);
  });

  it('programs are started only where it is known', () => {
    assert.deepEqual(main.filter((f) => /require\(\s*['"](?:node:)?child_process['"]\s*\)/.test(f.text)).map((f) => f.name).sort(), STARTS_PROGRAMS);
  });
});
