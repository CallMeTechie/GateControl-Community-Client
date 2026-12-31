#!/usr/bin/env node
'use strict';

/**
 * Prüft die Schalter („Fuses“) in einer gebauten Electron-Exe gegen package.json → build.electronFuses.
 *
 *   node scripts/check-fuses.js dist/win-unpacked      Ordner der App (darin <productName>.exe) oder die Datei selbst
 *
 * electron-builder setzt sie beim Packen. Fehlt der Eintrag in package.json, ändert Electron das Format oder ersetzt ein
 * späterer Schritt die Exe, fiele das sonst niemandem auf. Exit-Code 1: weicht ab oder nicht lesbar.
 *
 * Format (@electron/fuses, Version 1): Kennung, 1 Byte Version, 1 Byte Anzahl, dann je Schalter '0' (aus), '1' (an) oder
 * 'r' (entfernt).
 */

const fs = require('fs');
const path = require('path');

const SENTINEL = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX', 'ascii');
const NAMES = ['runAsNode', 'enableCookieEncryption', 'enableNodeOptionsEnvironmentVariable', 'enableNodeCliInspectArguments',
  'enableEmbeddedAsarIntegrityValidation', 'onlyLoadAppFromAsar', 'loadBrowserProcessSpecificV8Snapshot', 'grantFileProtocolExtraPrivileges'];
/** Diese drei sind immer aus, auch wenn package.json etwas anderes sagt. */
const ALWAYS_OFF = Object.freeze(['runAsNode', 'enableNodeOptionsEnvironmentVariable', 'enableNodeCliInspectArguments']);

/** Die Schalter einer Exe → [{ name: true | false | null }], einer je Kennung in der Datei. */
function readFuses(buf) {
  const out = [];
  for (let at = buf.indexOf(SENTINEL); at >= 0; at = buf.indexOf(SENTINEL, at + SENTINEL.length)) {
    const head = at + SENTINEL.length;
    const version = buf[head];
    const count = buf[head + 1];
    if (version !== 1) throw new Error(`Fuse-Version ${version} ist unbekannt`);
    const wire = buf.subarray(head + 2, head + 2 + count);
    if (wire.length !== count) throw new Error('Fuses abgeschnitten');
    out.push(Object.fromEntries(NAMES.slice(0, count).map((n, i) => [n, wire[i] === 0x31 ? true : wire[i] === 0x30 ? false : null])));
  }
  return out;
}

/** → Liste der Abweichungen ([]: alles wie verlangt). */
function check(buf, config) {
  const want = { ...(config || {}), ...Object.fromEntries(ALWAYS_OFF.map((n) => [n, false])) };
  const found = readFuses(buf);
  if (!found.length) return ['keine Fuses gefunden'];
  const bad = ALWAYS_OFF.filter((n) => !config || config[n] !== false).map((n) => `package.json: build.electronFuses.${n} fehlt oder ist nicht false`);
  for (const f of found) {
    for (const [n, v] of Object.entries(want)) {
      if (NAMES.includes(n) && f[n] !== v) bad.push(`${n}: ist ${f[n] === undefined ? 'unbekannt' : f[n]}, verlangt ${v}`);
    }
  }
  return bad;
}

if (require.main === module) {
  const { build } = require(path.join(__dirname, '..', 'package.json'));
  const args = process.argv.slice(2);
  if (!args.length) { console.error('Aufruf: node scripts/check-fuses.js <Ordner der App | exe> …'); process.exit(1); }
  let ok = true;
  for (const a of args) {
    let bad;
    try {
      const file = fs.statSync(a).isDirectory() ? path.join(a, `${build.productName}.exe`) : a;
      bad = check(fs.readFileSync(file), build.electronFuses);
    } catch (e) { bad = [e.message]; }
    if (bad.length) ok = false;
    console.log(`${a}: ${bad.length ? bad.join('; ') : `Fuses wie verlangt (${JSON.stringify(build.electronFuses)})`}`);
  }
  process.exit(ok ? 0 : 1);
}

module.exports = { readFuses, check, NAMES, ALWAYS_OFF, SENTINEL };
