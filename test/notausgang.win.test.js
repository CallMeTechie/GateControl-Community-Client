'use strict';

// The way out of the kill switch on a real Windows (job "Notausgang"): what runs beside the app starts it once more after a crash,
// asks when that does not work, and lifts exactly the block of GateControl Community. The "app" is a copy of node.exe under „Program
// Files“, the block is made with the firewall of the runner. Needs administrator rights. GC_EXIT_SHOTS: pictures of the windows.

const { describe, it, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const ON = process.platform === 'win32' && process.env.GC_EXIT === '1';
const SOURCE = path.join(__dirname, '..', 'resources', 'notausgang', 'internet-freigeben.ps1');
const PROGRAMS = process.env.ProgramFiles || '';
const APP = path.join(PROGRAMS, 'gc-exit-app');
const EXE = path.join(APP, 'gc-exit-app.exe');
const DIR = path.join(PROGRAMS, 'GateControl Community Notausgang');
const SCRIPT = path.join(DIR, 'internet-freigeben.ps1');
const LOG = path.join(APP, 'starts.txt');
const SHOTS = process.env.GC_EXIT_SHOTS;
const POWERSHELL = path.join(process.env.SystemRoot || '', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

const env = { ...process.env };
for (const k of Object.keys(env)) if (k.toLowerCase() === 'psmodulepath') delete env[k];
function ps(script) {
  const r = spawnSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference='Stop'; ${script}`], { encoding: 'utf8', env, timeout: 120000 });
  assert.equal(r.status, 0, `${script}\n${r.stdout}${r.stderr}${r.error || ''}`);
  return r.stdout.trim();
}
const RULES = ['GateControl_Community_KS_Allow_Loopback', 'GateControl_Community_KS_Allow_VPN_Out'];
const THEIRS = 'GateControl_Pro_KS_Allow_Loopback';
const OTHERS = ['GateControl_ProKS_Allow_Loopback', 'GateControl Community WireGuard gc-exit', 'gc-exit True Image', 'My GateControl_Community_KS_ rule'];
const shut = () => ps("(Get-NetFirewallProfile -PolicyStore PersistentStore | Sort-Object Name | ForEach-Object { '{0} {1}' -f $_.DefaultOutboundAction, $_.DefaultInboundAction }) -join ','");
const rules = () => ps("(Get-NetFirewallRule -PolicyStore PersistentStore | Where-Object { $_.DisplayName -like '*GateControl*' -or $_.DisplayName -like 'gc-exit T*' } | ForEach-Object DisplayName | Sort-Object -Unique) -join ','").split(',');
/** As the kill switch does it: rules first, then the default. The runner keeps its way to GitHub. */
function block({ only = RULES, policy = true } = {}) {
  for (const n of [...only, ...OTHERS]) ps(`New-NetFirewallRule -PolicyStore PersistentStore -DisplayName '${n}' -Direction Outbound -Action Allow -LocalPort 65000 -Protocol UDP | Out-Null`);
  // what the runner itself needs goes on, except for the test's own connections (node.exe)
  ps("New-NetFirewallRule -PolicyStore PersistentStore -DisplayName 'gc-exit keep' -Direction Outbound -Action Allow -Protocol Any | Out-Null; New-NetFirewallRule -PolicyStore PersistentStore -DisplayName 'gc-exit probe' -Direction Outbound -Action Block -Protocol TCP -RemotePort 65123 | Out-Null");
  const there = rules();
  assert.deepEqual([...only, ...OTHERS].filter((n) => !there.includes(n)), [], 'all rules are there before it starts');
  if (policy) ps("Set-NetFirewallProfile -PolicyStore PersistentStore -All -DefaultOutboundAction Block");
}
const names = [...RULES, ...OTHERS, THEIRS, 'GateControl_KS_Allow_Loopback', 'gc-exit keep', 'gc-exit probe'].map((n) => `'${n}'`).join(',');
const clean = (was) => ps(`Get-NetFirewallRule -PolicyStore PersistentStore | Where-Object { ${names} -contains $_.DisplayName } | Remove-NetFirewallRule; ${was ? `Set-NetFirewallProfile -PolicyStore PersistentStore -All -DefaultOutboundAction ${was}` : ''}`);

const { seen, count, window, click, shot: picture } = require('./support/exit-window')(ps);
const shot = (name) => picture(SHOTS, name);

const starts = () => { try { return fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean); } catch { return []; } };
const watchers = () => Number(ps("@(Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*internet-freigeben.ps1*' }).Count"));
/** The app: writes down that it was started, starts the script beside itself, and ends with the code in its file. */
const quoted = (t) => `@"${t.replace(/"/g, '""')}"`;
const PROGRAM = `using System; using System.Diagnostics; using System.IO; using System.Threading;
class App { static int Main(string[] args) {
  File.AppendAllText(${quoted(LOG)}, (args.Length == 0 ? "-" : string.Join(" ", args)) + "\\n");
  Process.Start(new ProcessStartInfo(${quoted(POWERSHELL)}, ${quoted(`-NoProfile -ExecutionPolicy Bypass -File "${SCRIPT}" -Watch`)}) { UseShellExecute = false, CreateNoWindow = true });
  string file = Path.Combine(${quoted(APP)}, args.Length == 0 ? "first" : "second");
  while (true) { Thread.Sleep(200); if (File.Exists(file)) return int.Parse(File.ReadAllText(file)); }
} }`;
/** The same as a script for node.exe, started as the app does it (src/main/block-exit.js) */
const MAIN = `require('fs').appendFileSync(${JSON.stringify(LOG)}, '-\\n');
require(${JSON.stringify(path.join(__dirname, '..', 'src', 'main', 'block-exit.js'))}).startApart(${JSON.stringify(POWERSHELL)}, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ${JSON.stringify(SCRIPT)}, '-Watch'], process.env);
setInterval(() => {}, 1000);
`;
const will = (when, code) => fs.writeFileSync(path.join(APP, when), String(code));
/** As scripts/installer.nsh notes it: which process, and when it began (moved by some seconds) */
const noted = (pid, seconds = 0) => ps(`New-Item -Force 'HKLM:\\SOFTWARE\\GateControl Community Notausgang' | Out-Null; Set-ItemProperty 'HKLM:\\SOFTWARE\\GateControl Community Notausgang' Installer ('{0} {1}' -f ${pid}, (Get-Process -Id ${pid}).StartTime.AddSeconds(${seconds}).ToFileTimeUtc())`);
const app = () => spawn(EXE, [], { stdio: 'ignore' });
const gone = async () => { for (let i = 0; i < 120 && watchers() > 0; i++) await sleep(500); return watchers() === 0; };

describe('the way out of the kill switch', { skip: ON ? false : 'GC_EXIT is not set', concurrency: false }, () => {
  let was;
  before(() => {
    was = ps('(Get-NetFirewallProfile -PolicyStore PersistentStore -Name Public).DefaultOutboundAction');
    for (const d of [APP, DIR]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(APP, 'app.cs'), PROGRAM);
    const made = spawnSync(path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'), ['/nologo', '/target:winexe', `/out:${EXE}`, path.join(APP, 'app.cs')], { encoding: 'utf8' });
    assert.equal(made.status, 0, made.stdout);
    fs.writeFileSync(path.join(APP, 'main.js'), MAIN);
    fs.copyFileSync(SOURCE, SCRIPT);
  });
  afterEach(() => {
    try { console.log(`fehler.txt: ${fs.readFileSync(path.join(DIR, 'fehler.txt'), 'utf8')}`); fs.rmSync(path.join(DIR, 'fehler.txt')); } catch { /* nothing went wrong */ }
    spawnSync('taskkill', ['/f', '/im', 'gc-exit-app.exe']);
    ps("Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*internet-freigeben.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }");
    clean(was);
    for (const f of [LOG, path.join(APP, 'first'), path.join(APP, 'second'), path.join(DIR, 'freigegeben.txt')]) fs.rmSync(f, { force: true });
  });
  after(() => { clean(was); for (const d of [APP, DIR]) fs.rmSync(d, { recursive: true, force: true }); });

  it('a crash while it blocks: started once more, and nobody is asked as long as it runs', async () => {
    block();
    const before = shut();
    const a = app();
    await sleep(6000);
    spawnSync('taskkill', ['/f', '/pid', String(a.pid)]);
    for (let i = 0; i < 60 && starts().length < 2; i++) await sleep(500);
    await sleep(5000);
    assert.deepEqual(starts(), ['-', '--after-crash']);
    assert.equal(seen(), null);
    assert.equal(shut(), before, 'nothing was opened');
  });

  it('it crashes again: no loop, the question; kept blocked it stays so', async () => {
    block();
    const before = shut();
    will('second', 7);
    const a = app();
    await sleep(6000);
    spawnSync('taskkill', ['/f', '/pid', String(a.pid)]);
    const w = await window();
    assert.ok(w, 'it asks');
    assert.equal(w.off, false, 'and can be seen');
    assert.match(w.text.join(' '), /no longer running|nicht mehr/);
    shot('fenster-nach-zwei-abstuerzen');
    click(1);
    assert.equal(await gone(), true);
    await sleep(5000);
    assert.deepEqual([starts(), seen(), shut()], [['-', '--after-crash'], null, before]);
    assert.equal(fs.existsSync(path.join(DIR, 'freigegeben.txt')), false);
  });

  it('started again it ends at once with 0 (it takes itself for a second one): it is asked, and not started once more', async () => {
    block();
    will('second', 0);
    const a = app();
    await sleep(6000);
    spawnSync('taskkill', ['/f', '/pid', String(a.pid)]);
    assert.ok(await window());
    assert.deepEqual(starts(), ['-', '--after-crash']);
  });

  it('unblocked: exactly the block of GateControl Community is gone, and the app hears of it', async () => {
    block({ only: [...RULES, 'GateControl_KS_Allow_Loopback'] });
    const before = shut();
    assert.match(before, /^Block /);
    spawn(POWERSHELL, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', SCRIPT], { stdio: 'ignore', env });
    assert.ok(await window());
    shot('fenster-startmenue');
    click(0);
    assert.ok(await window('free again') || await window('wieder frei', 1000));
    shot('fenster-frei');
    click(0);
    assert.equal(shut(), before.replace(/Block (\w+)/g, 'Allow $1'), 'the way in is as it was');
    assert.deepEqual(rules().filter((r) => [...RULES, ...OTHERS, 'GateControl_KS_Allow_Loopback'].includes(r)).sort(), [...OTHERS].sort());
    assert.match(fs.readFileSync(path.join(DIR, 'freigegeben.txt'), 'utf8'), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  });

  // the counter-checks
  it('ended in order, and nothing blocks: nothing happens', async () => {
    const a = app();
    await sleep(6000);
    spawnSync('taskkill', ['/f', '/pid', String(a.pid)]);
    assert.equal(await gone(), true);
    assert.deepEqual([starts(), seen()], [['-'], null]);
  });

  it('it runs again already (somebody opened it, or an installer): nobody is asked, and it is not started', async () => {
    block();
    const a = app();
    await sleep(6000);
    const b = app();
    await sleep(3000);
    spawnSync('taskkill', ['/f', '/pid', String(a.pid)]);
    for (const end = Date.now() + 35000; Date.now() < end; await sleep(2000)) assert.equal(seen(), null);
    assert.deepEqual(starts(), ['-', '-']);
    assert.equal(b.exitCode, null);
  });

  it('an installer ends it: it is not started in between; what is left after that is asked', async () => {
    block();
    const installer = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 1e6)'], { stdio: 'ignore' });
    try {
      noted(installer.pid);
      const a = app();
      await sleep(6000);
      spawnSync('taskkill', ['/f', '/pid', String(a.pid)]);
      await sleep(20000);
      assert.deepEqual([starts(), seen()], [['-'], null]);
      installer.kill();
      assert.ok(await window());
      assert.deepEqual(starts(), ['-']);
    } finally { installer.kill(); ps("Remove-Item 'HKLM:\\SOFTWARE\\GateControl Community Notausgang'"); }
  });

  it('the number of an installer that is long gone belongs to somebody else now: as ever', async () => {
    block();
    try {
      noted(process.pid, -600);
      const a = app();
      await sleep(6000);
      spawnSync('taskkill', ['/f', '/pid', String(a.pid)]);
      for (let i = 0; i < 40 && starts().length < 2; i++) await sleep(500);
      assert.deepEqual(starts(), ['-', '--after-crash']);
    } finally { ps("Remove-Item 'HKLM:\\SOFTWARE\\GateControl Community Notausgang'"); }
  });

  it('ended by the person, only the block is left: it asks, and does not start it again; the start menu asks as well', async () => {
    block();
    app();
    await sleep(6000);
    will('first', 0);
    assert.ok(await window());
    assert.deepEqual(starts(), ['-']);
    assert.equal(count(), 1);
    spawn(POWERSHELL, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', SCRIPT], { stdio: 'ignore', env });
    for (let i = 0; i < 40 && count() < 2; i++) await sleep(500);
    assert.equal(count(), 2);
  });

  // the other app stands for itself with its entry in the registry, its rule, and its own way out
  const other = { key: 'HKLM:\\SOFTWARE\\c2dd862a-ec97-546e-8067-c1923aed53b2', exit: path.join(PROGRAMS, 'GateControl Pro Notausgang') };
  const menu = () => spawn(POWERSHELL, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', SCRIPT], { stdio: 'ignore', env });
  const both = async ({ installed = true, exit = true } = {}) => {
    if (installed) ps(`New-Item -Force '${other.key}' | Out-Null; Set-ItemProperty '${other.key}' InstallLocation 'C:\\gc-test'`);
    if (exit) { fs.mkdirSync(other.exit, { recursive: true }); fs.writeFileSync(path.join(other.exit, 'internet-freigeben.ps1'), ''); }
    block({ only: [...RULES, THEIRS] });
    const before = shut();
    menu();
    assert.ok(await window());
    click(0);
    return before;
  };
  const noOther = () => { ps(`if (Test-Path '${other.key}') { Remove-Item '${other.key}' }`); fs.rmSync(other.exit, { recursive: true, force: true }); };
  const left = () => [rules().filter((r) => RULES.includes(r)), rules().includes(THEIRS)];

  for (const installed of [false, true]) it(`only rules of an old version are left, the other app is ${installed ? 'there as well' : 'not there'}: it unblocks`, async () => {
    try {
      if (installed) ps(`New-Item -Force '${other.key}' | Out-Null; Set-ItemProperty '${other.key}' InstallLocation 'C:\\gc-test'`);
      block({ only: ['GateControl_KS_Allow_Loopback'] });
      const before = shut();
      spawn(POWERSHELL, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', SCRIPT], { stdio: 'ignore', env });
      const w = await window();
      assert.equal(w?.buttons.length, 2, JSON.stringify(w));
      click(0);
      assert.ok(await window('free again') || await window('wieder frei', 1000));
      click(0);
      assert.equal(shut(), before.replace(/Block (\w+)/g, 'Allow $1'));
      assert.equal(rules().includes('GateControl_KS_Allow_Loopback'), false);
    } finally { noOther(); }
  });

  it('GateControl Pro blocks as well: its block stays, and the window says where it is lifted', async () => {
    try {
      const before = await both();
      const w = await window('GateControl Pro');
      shot('fenster-andere-app');
      assert.ok(w, JSON.stringify(seen()));
      assert.equal(w.buttons.length, 1);
      click(0);
      assert.deepEqual([shut(), ...left()], [before, [], true]);
      await sleep(2000);
      menu(); // once more: it is not ours
      assert.ok(await window('GateControl Pro'));
      click(0);
    } finally { noOther(); }
  });

  it('… and has no way out of its own (an older version): a second button lifts that, too', async () => {
    try {
      const before = await both({ exit: false });
      const w = await window('GateControl Pro');
      shot('fenster-andere-app-ohne-notausgang');
      assert.equal(w?.buttons.length, 2, JSON.stringify(seen()));
      assert.equal(shut(), before, 'not before it is clicked');
      click(0);
      assert.ok(await window('free again') || await window('wieder frei', 1000));
      click(0);
      assert.deepEqual([shut(), ...left()], [before.replace(/Block (\w+)/g, 'Allow $1'), [], true]);
    } finally { noOther(); }
  });

  it('only rules of GateControl Pro are left, it is not installed: the internet is free', async () => {
    const before = await both({ installed: false, exit: false });
    assert.ok(await window('free again') || await window('wieder frei', 1000));
    click(0);
    assert.deepEqual([shut(), ...left()], [before.replace(/Block (\w+)/g, 'Allow $1'), [], true]);
  });

  it('a block of somebody else is none of its business', async () => {
    block({ only: [] });
    const before = shut();
    spawn(POWERSHELL, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', SCRIPT], { stdio: 'ignore', env });
    const w = await window();
    assert.ok(w && w.buttons.length === 1, JSON.stringify(w));
    shot('fenster-sperrt-nicht');
    click(0);
    assert.equal(shut(), before);
  });

  it('an app that does not lie under „Program Files“ is not started by it', async () => {
    block();
    const copy = path.join(process.env.RUNNER_TEMP || process.env.TEMP, 'gc-exit-app.exe');
    fs.copyFileSync(process.execPath, copy);
    try {
      const a = spawn(copy, [path.join(APP, 'main.js')], { stdio: 'ignore' });
      await sleep(6000);
      spawnSync('taskkill', ['/f', '/pid', String(a.pid)]);
      assert.ok(await window());
      assert.deepEqual(starts(), ['-']);
    } finally { spawnSync('taskkill', ['/f', '/im', 'gc-exit-app.exe']); await sleep(500); fs.rmSync(copy, { force: true }); }
  });
});
