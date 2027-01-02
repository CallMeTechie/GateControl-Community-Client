'use strict';

// The way out of the kill switch when the app is gone: where it lies, when it runs beside the app, and what counts as a crash.
// The script itself on a real Windows: test/notausgang.win.test.js.

const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { createBlockExit, crashed, SCRIPT, FREED, ENTRIES, FOLDER, MARK } = require('../src/main/block-exit');

const ROOT = path.join(__dirname, '..');
const log = { info() {}, warn() {}, error() {} };
const made = [];
afterEach(() => { for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

function setup({ lang = 'de', platform = 'win32', fails = false, pc = null, person = 'A' } = {}) {
  const dir = pc || fs.mkdtempSync(path.join(os.tmpdir(), 'gc-exit-'));
  if (!pc) made.push(dir);
  const at = { folder: path.join(dir, 'programs', FOLDER), menu: path.join(dir, 'menu'), source: path.join(dir, 'source.ps1') };
  fs.mkdirSync(at.folder, { recursive: true });
  fs.mkdirSync(at.menu, { recursive: true });
  fs.writeFileSync(at.source, 'one');
  const started = [];
  const now = { lang };
  const exit = createBlockExit({
    log, lang: () => now.lang, again: 20,
    os: {
      platform, folder: () => { fs.mkdirSync(at.folder, { recursive: true }); return at.folder; }, made: () => fs.existsSync(at.folder), person: () => person, menu: () => at.menu, source: () => at.source, powershell: () => 'C:\\Windows\\powershell.exe', env: () => ({ A: '1' }),
      link: (file, to) => fs.writeFileSync(file, JSON.stringify(to)),
      start: (exe, args, env) => {
        if (fails) throw new Error('E');
        const c = Object.assign(new EventEmitter(), { kill() { c.killed = true; c.emit('exit', null); } });
        started.push({ exe, args, env, c });
        return c;
      },
    },
  });
  return { dir, at, exit, started, now };
}
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

describe('the way out of a block', () => {
  it('runs beside the app only while it blocks, from the folder of its own, with nothing the app could say to it', async () => {
    const { at, exit, started } = setup();
    exit.blocks(false);
    assert.equal(started.length, 0);
    exit.blocks(true);
    exit.blocks(true);
    assert.equal(started.length, 1);
    assert.equal(exit.watching, true);
    const [{ exe, args, env }] = started;
    assert.equal(exe, 'C:\\Windows\\powershell.exe');
    assert.deepEqual(args.slice(-3), ['-File', path.join(at.folder, SCRIPT), '-Watch']);
    assert.deepEqual(env, { A: '1' });
    // it has ended although it still blocks: another one, after a moment
    started[0].c.emit('exit', 1);
    assert.equal(exit.watching, false);
    await sleep(60);
    assert.equal(started.length, 2);
    exit.blocks(false);
    assert.equal(started[1].c.killed, true);
    await sleep(60);
    assert.deepEqual([started.length, exit.watching], [2, false]);
  });

  it('cannot be started: the app does not count on it', () => {
    const { exit } = setup({ fails: true });
    exit.blocks(true);
    assert.equal(exit.watching, false);
    exit.blocks(false);
  });

  it('is in the start menu as long as the kill switch is wanted, always as this version brings it', () => {
    const { at, exit, now } = setup();
    const all = () => [fs.readdirSync(at.folder).filter((n) => !MARK.test(n)), fs.readdirSync(at.menu)];
    exit.wanted(true);
    assert.deepEqual(all(), [[SCRIPT], [ENTRIES.de]]);
    const link = JSON.parse(fs.readFileSync(path.join(at.menu, ENTRIES.de), 'utf8'));
    assert.match(link.args, /-File ".*internet-freigeben\.ps1"$/);
    fs.writeFileSync(at.source, 'two');
    now.lang = 'en';
    exit.wanted(true);
    assert.equal(fs.readFileSync(path.join(at.folder, SCRIPT), 'utf8'), 'two');
    assert.deepEqual(all()[1], [ENTRIES.en]);
    fs.writeFileSync(path.join(at.folder, FREED), '2027-01-02T03:04:05Z\r\n');
    assert.equal(exit.freedAt(), Date.parse('2027-01-02T03:04:05Z'));
    exit.wanted(false);
    assert.deepEqual(all(), [[], []]);
    assert.equal(exit.freedAt(), null);
  });

  it('two persons on one PC: the entry stays until nobody has the kill switch on', () => {
    const a = setup();
    const b = setup({ pc: a.dir, person: 'B' });
    a.exit.wanted(true);
    b.exit.wanted(false); // B never had it on
    b.exit.wanted(true);
    b.exit.wanted(false);
    assert.deepEqual([fs.readdirSync(a.at.menu), fs.existsSync(path.join(a.at.folder, SCRIPT))], [[ENTRIES.de], true]);
    a.exit.wanted(false);
    assert.deepEqual([fs.readdirSync(a.at.menu), fs.readdirSync(a.at.folder)], [[], []]);
  });

  it('while it blocks, the entry comes back whoever removes it; turned off meanwhile, it goes when the block does', async () => {
    const { at, exit } = setup();
    const menu = () => fs.readdirSync(at.menu);
    exit.blocks(true); // also without „wanted“
    assert.deepEqual(menu(), [ENTRIES.de]);
    fs.rmSync(path.join(at.menu, ENTRIES.de));
    fs.rmSync(path.join(at.folder, SCRIPT));
    await sleep(60);
    assert.deepEqual([menu(), fs.existsSync(path.join(at.folder, SCRIPT))], [[ENTRIES.de], true]);
    exit.wanted(false);
    assert.deepEqual(menu(), [ENTRIES.de]);
    exit.blocks(false);
    assert.deepEqual(menu(), []);
    await sleep(60);
    assert.deepEqual(menu(), []);
  });

  it('the entry cannot be made: it is watched all the same', () => {
    const { at, exit } = setup();
    fs.rmSync(at.menu, { recursive: true });
    exit.blocks(true);
    assert.equal(exit.watching, true);
    exit.blocks(false);
  });

  it('never turned on: asking when it was unblocked makes no folder', () => {
    const { at, exit } = setup();
    fs.rmdirSync(at.folder);
    exit.freedAt();
    exit.wanted(false);
    assert.equal(fs.existsSync(at.folder), false);
  });

  it('only on Windows', () => {
    const { at, exit, started } = setup({ platform: 'linux' });
    exit.blocks(true);
    exit.wanted(true);
    assert.deepEqual([started.length, fs.readdirSync(at.menu), exit.freedAt()], [0, [], null]);
  });

  it('the uninstaller removes the same names, after it has lifted the block', () => {
    const nsh = fs.readFileSync(path.join(ROOT, 'scripts', 'installer.nsh'), 'utf8');
    for (const name of [FOLDER, SCRIPT, FREED, ...Object.values(ENTRIES)]) assert.ok(nsh.includes(name), name);
    const un = nsh.slice(nsh.indexOf('!macro customUnInstall'));
    assert.ok(un.includes("GetFiles('an-*.txt')") && MARK.test('an-0123456789abcdef.txt'));
    assert.ok(un.indexOf('GC_CLEANUP_KILLSWITCH_FIREWALL') < un.indexOf('${GC_EXIT_DIR}'));
  });

  it('the script takes one switch, and nothing else from outside', () => {
    const raw = fs.readFileSync(path.join(ROOT, 'resources', 'notausgang', SCRIPT));
    assert.ok(raw.every((b) => b < 128), 'plain ASCII: PowerShell 5.1 reads it the same everywhere');
    const text = raw.toString().replace(/^\s*#.*$/gm, '');
    assert.match(text, /^\s*param\(\[switch\]\$Watch\)/);
    // PowerShell takes $old and $OLD for the same variable
    const names = {};
    for (const [, name] of text.matchAll(/\$(?:script:)?([A-Za-z_]\w*)/g)) (names[name.toLowerCase()] ||= new Set()).add(name);
    assert.deepEqual(Object.values(names).filter((n) => n.size > 1).map((n) => [...n]), []);
    assert.doesNotMatch(text, /\$args\b(?!\s*})|\$input|\$env:(?!PSModulePath\b)|Invoke-Expression|\biex\b|DownloadString|EncodedCommand/);
  });
});

const PWSH = process.env.GC_PWSH || 'pwsh';
const noPwsh = spawnSync(PWSH, ['-NoProfile', '-Command', 'exit 0']).status !== 0 && 'PowerShell is not there';
it('the script removes its own rules and no others, and opens when nobody else blocks', { skip: noPwsh }, () => {
  const r = spawnSync(PWSH, ['-NoProfile', '-File', path.join(__dirname, 'support', 'exit-rules.ps1'), path.join(ROOT, 'resources', 'notausgang', SCRIPT), 'Community', 'Pro'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout.match(/^ok /gm).length, 7);
});

describe('a crash while it blocked', () => {
  const file = (body) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-state-'));
    made.push(dir);
    const f = path.join(dir, 'killswitch-state.json');
    if (body !== null) fs.writeFileSync(f, body);
    return f;
  };
  const state = (o = {}) => JSON.stringify({ blocking: true, updatedAt: '2027-01-02T10:00:00Z', ...o });
  const at = (s) => Date.parse(s);
  for (const [what, body, more, is] of [
    ['it blocked', state(), {}, true],
    ['not readable: it may block', '{', {}, true],
    ['lifted in order', null, {}, false],
    ['only rules were left', state({ blocking: false }), {}, false],
    ['Windows ended it', state(), { withWindows: true }, false],
    ['the kill switch is not wanted', state(), { wanted: false }, false],
    ['unblocked since', state(), { freedAt: at('2027-01-02T11:00:00Z') }, false],
    ['unblocked long before', state(), { freedAt: at('2027-01-01T11:00:00Z') }, true],
  ]) it(what, () => assert.equal(crashed({ stateFile: file(body), wanted: true, withWindows: false, ...more }), is));
});
