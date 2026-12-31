'use strict';

// Die Schalter der gebauten Exe (package.json build.electronFuses): gesetzt, in jedem Bau geprüft
// (scripts/check-fuses.js), und die Prüfung merkt jede Abweichung.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { readFuses, check, ALWAYS_OFF, SENTINEL } = require('../scripts/check-fuses');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const { build } = JSON.parse(read('package.json'));
const OFF = Object.fromEntries(ALWAYS_OFF.map((n) => [n, false]));
const exe = (wire, version = 1) => Buffer.concat([Buffer.from('MZ....'), SENTINEL, Buffer.from([version, wire.length]), Buffer.from(wire), Buffer.from('....')]);

describe('Electron fuses', () => {
  it('package.json schaltet die drei ab', () => {
    assert.deepEqual(ALWAYS_OFF.map((n) => build.electronFuses[n]), [false, false, false]);
  });

  it('die Prüfung liest die Exe und nennt jede Abweichung', () => {
    assert.deepEqual(check(exe('01000101'), OFF), []);
    assert.equal(readFuses(exe('01000101'))[0].enableCookieEncryption, true);
    assert.equal(check(exe('11110001'), OFF).length, 3); // wie Electron sie ausliefert
    assert.match(check(exe('0100r101'), { ...OFF, enableEmbeddedAsarIntegrityValidation: true })[0], /enableEmbeddedAsarIntegrityValidation/);
    assert.equal(check(exe('01000101'), undefined).length, 3); // Eintrag fehlt in package.json
    assert.equal(check(exe('01000101'), { ...OFF, runAsNode: true }).length, 1);
    assert.deepEqual(check(Buffer.from('MZ'), OFF), ['keine Fuses gefunden']);
    assert.match(check(exe('01'), OFF)[0], /enableNodeOptionsEnvironmentVariable: ist unbekannt/);
    assert.equal(check(Buffer.concat([exe('01000101'), exe('11110001')]), OFF).length, 3);
    assert.throws(() => check(exe('01000101', 2), OFF), /unbekannt/);
    assert.throws(() => check(exe('01000101').subarray(0, 44), OFF), /abgeschnitten/);
  });

  it('jeder Bau prüft: Installer, Portable nach dem letzten Schreiben, installierte App', () => {
    const rel = read('.github', 'workflows', 'release.yml');
    const at = [...rel.matchAll(/node scripts\/check-fuses\.js dist\/win-unpacked/g)].map((m) => m.index);
    assert.equal(at.length, 2);
    assert.ok(rel.indexOf('npm run build:installer') < at[0] && at[0] < rel.indexOf('--win dir'));
    assert.ok(rel.indexOf('--set-requested-execution-level') < at[1] && at[1] < rel.indexOf('Compress-Archive'));
    assert.match(read('.github', 'workflows', 'e2e-windows.yml'), /--win nsis[^\n]*\n\n[^\n]*Check Electron fuses[\s\S]*?check-fuses\.js dist\/win-unpacked/);
    assert.match(read('test', 'e2e', 'installer-smoke.ps1'), /check-fuses\.js'\) \$instDir/);
  });
});
