'use strict';

// A real update of the installed app on Windows – nothing of it is a fake (no app-hooks.js, no stub of the updater):
//
//   node test/e2e/real-update.js keys      a throwaway signing key for the two test builds (never committed, never uploaded)
//   ./test/e2e/like-a-pc.ps1               first: the person is signed in as on an ordinary PC
//   node test/e2e/real-update.js run       needs dist-a and dist-b: two installers of this tree, A older than B, signed by it;
//                                          dist-released: the released installer (setup.exe) with its manifest
//
//   1. the released app is installed and runs; the installer of A is started the way that app does it → A runs, one process,
//      the settings are there
//   2. A finds B at a test server (https, signed manifest), loads it into its folder, checks it, starts it → B runs, the same,
//      with its window and without the VPN, as A was
//   3. the installer of B by hand → its last page waits for the person
//   4. an update after which Windows refuses to start the app → the last page is there again, and its button starts it
//   5. the kill switch blocks and the app is ended from outside: it comes back once, the second time the question of Windows'
//      PowerShell unblocks; then uninstalled while it blocks and nothing of it runs: nothing is left, and the internet is free
//   6. with dist-other, the released other app: both block, and each lifts only its own block
//
// The window is driven through Chromium's own debugging port. Two things differ from a release, both only in the test builds: the public
// key, and the fuse that lets NODE_EXTRA_CA_CERTS name the certificate of the test server.
// For a machine of its own (CI): it installs, ends processes and leaves the app behind. Elevated.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const pkg = require(path.join(ROOT, 'package.json'));
const PRODUCT = /\bpro\b/i.test(pkg.build.productName) ? 'pro' : 'community';
const TEMP = process.env.RUNNER_TEMP || require('node:os').tmpdir();
const KEY_FILE = path.join(TEMP, 'gc-test-signing-key.pem');
const PUB_FILE = path.join(ROOT, 'build', 'update-signing.pub');

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const t0 = Date.now();
const say = (text) => console.log(`[${String(Math.round((Date.now() - t0) / 1000)).padStart(4)} s] ${text}`);
function must(ok, what) {
  if (!ok) throw new Error(`FAILED: ${what}`);
  say(`ok   ${what}`);
}

function keys() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.writeFileSync(KEY_FILE, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  fs.writeFileSync(PUB_FILE, publicKey.export({ type: 'spki', format: 'pem' }));
  console.log('a throwaway key for this run');
}

// ── Windows ──
const DIR = path.join(process.env.ProgramFiles || 'C:\\Program Files', pkg.build.productName);
const EXE = path.join(DIR, `${pkg.build.productName}.exe`);
const ps = (script, env = {}) => execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference='Stop'; ${script}`], { encoding: 'utf8', timeout: 60000, env: { ...process.env, ...env } }).trim();
const list = (script, env) => { const t = ps(`ConvertTo-Json -Compress -Depth 3 @(${script})`, env); return t ? JSON.parse(t) : []; };
const version = () => { if (!fs.existsSync(EXE)) return null; try { return ps('(Get-Item -LiteralPath $env:GC_FILE).VersionInfo.ProductVersion', { GC_FILE: EXE }).split('.').slice(0, 3).join('.'); } catch { return null; } };
/** Processes of the installed app; main: not the ones Chromium starts itself. */
const processes = () => list("Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $env:GC_FILE } | Select-Object ProcessId, CommandLine, @{ n = 'Since'; e = { $_.CreationDate.ToString('o') } }", { GC_FILE: EXE })
  .map((p) => ({ pid: p.ProcessId, since: p.Since, main: !/ --type=/.test(p.CommandLine || ''), line: p.CommandLine }));
const mains = () => processes().filter((p) => p.main);
/** Which process it is; Windows gives the number of one that has ended to the next one. */
const idOf = (p) => `${p.pid} ${p.since}`;
const installers = () => list("Get-CimInstance Win32_Process | Where-Object { $_.Name -like '*Setup*' -or $_.Name -like 'Un_*' -or $_.Name -like 'old-uninstaller*' } | Select-Object ProcessId, Name");

/** The window of the installer: what its first button says (and, with press, pressing it as the person does). → text | null */
function installerButton(press = false) {
  return ps(`
    Add-Type -Namespace Gc -Name Ui -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr w, int id); [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr w, System.Text.StringBuilder t, int n); [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr w); [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr w, uint m, IntPtr a, IntPtr b);'
    foreach ($p in Get-Process | Where-Object { $_.ProcessName -like '*Setup*' -and $_.MainWindowHandle -ne 0 }) {
      $b = [Gc.Ui]::GetDlgItem($p.MainWindowHandle, 1)
      if ($b -eq 0 -or -not [Gc.Ui]::IsWindowEnabled($b)) { continue }
      $t = New-Object System.Text.StringBuilder 100
      [void][Gc.Ui]::GetWindowTextW($b, $t, 100)
      if ($env:GC_PRESS -eq '1') { [void][Gc.Ui]::PostMessageW($b, 0x00F5, 0, 0) }
      $t.ToString(); break
    }`, { GC_PRESS: press ? '1' : '' }) || null;
}

async function until(what, fn, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const r = await fn();
    if (r) return r;
    if (Date.now() > end) throw new Error(`FAILED: ${what} (not within ${ms / 1000} s)`);
    await sleep(1000);
  }
}
async function endApp() {
  for (const p of mains()) { try { process.kill(p.pid); } catch { /* gone */ } }
  await until('the app has ended', () => processes().length === 0, 30000);
}

/** As a double click of the person: with the rights of a normal user, which Windows raises (like-a-pc.ps1). */
const asPerson = (file, args = '') => execFileSync('pwsh', ['-NoProfile', '-File', path.join(__dirname, 'as-person.ps1')], { timeout: 60000, env: { ...process.env, GC_FILE: file, GC_ARGS: args } });

// ── The Explorer, whose desktop this is: through it the installer starts the app ──
const WER = "Get-WinEvent -FilterHashtable @{ LogName='Application'; Id=1000; StartTime=(Get-Date).AddMinutes(-15) } -ErrorAction SilentlyContinue | Where-Object { $_.Message -match 'explorer\\.exe' } | Select-Object -First 1 | ForEach-Object { '{0:HH:mm:ss} {1}' -f $_.TimeCreated, (($_.Message -split '\\r?\\n')[0..2] -join ', ') }";
const desktopOf = () => Number(ps(`
  Add-Type -Namespace Gc -Name Desk -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr GetShellWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr w, out uint p);'
  $p = 0; [void][Gc.Desk]::GetWindowThreadProcessId([Gc.Desk]::GetShellWindow(), [ref]$p); $p`));
/** Nobody starts it again here when it has ended (like-a-pc.ps1): said, and started as at a sign-in. */
async function needDesktop() {
  if (desktopOf()) return;
  say(`the Explorer has ended by itself: ${ps(WER) || 'nothing in the log of Windows'} – started again`);
  asPerson(path.join(process.env.SystemRoot, 'explorer.exe'));
  await until('the desktop is there again', desktopOf, 60000);
  await sleep(3000);
}

// ── The app, with its window ──
const PORT = 9333;
async function open(exe = EXE, port = PORT) {
  const { chromium } = require('@playwright/test');
  await needDesktop();
  asPerson(exe, `--remote-debugging-port=${port}`);
  const browser = await until('the window can be reached', () => chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => null), 60000);
  const page = await until('the page of the app is there', async () => {
    for (const c of browser.contexts()) for (const p of c.pages()) if (await p.evaluate(() => !!globalThis.gatecontrol).catch(() => false)) return p;
    return null;
  }, 30000);
  return { browser, page };
}
const settings = (page) => page.evaluate(() => window.gatecontrol.config.getAll());

/** The installer has put its files there. page: somebody has to press the button on its last page; otherwise nothing is pressed. */
async function arrived(want, before, { page = false, updated = !page } = {}) {
  await until(`the files are those of ${want}`, () => version() === want, 180000);
  if (page) {
    const button = await until('the installer shows its last page', () => { const t = installerButton(); return t && /finish|fertig/i.test(t) && t; }, 120000);
    await sleep(5000);
    must(mains().length === 0, `„${button}“ is waiting, nothing runs`);
    installerButton(true);
  }
  const running = await until('the app was started by the installer', () => { const m = mains(); return m.length && m; }, 120000);
  await until('no installer is left', () => installers().length === 0, 60000);
  must(running.every((p) => !before.includes(idOf(p))), `${want} runs, the installer has ended${page ? '' : ' by itself'}`);
  must(running[0].line.includes('--updated') === updated, running.map((p) => p.line).join(' | '));
  await sleep(20000);
  const later = mains();
  must(later.length === 1, `after 20 s exactly one runs (${later.length})`);
  must(idOf(later[0]) === idOf(running[0]), 'it is still the same one');
}
/** Does the app show a window? */
const visible = () => ps('(Get-Process -Id $env:GC_PID).MainWindowHandle', { GC_PID: String(mains()[0].pid) }) !== '0';

function only(dir, re) {
  const f = fs.readdirSync(path.join(ROOT, dir)).filter((n) => re.test(n));
  if (f.length !== 1) throw new Error(`${dir}: ${f.length} files`);
  return path.join(ROOT, dir, f[0]);
}
const installerOf = (dir) => only(dir, /Setup.*\.exe$/);
const versionOf = (dir) => JSON.parse(fs.readFileSync(path.join(ROOT, dir, 'update-manifest.json'), 'utf8')).version;

/** The released app, as the workflow has loaded it into dist-released: nothing is started before it is the signed file. */
function released(from = 'dist-released') {
  const dir = path.join(ROOT, from);
  const [manifest, signature] = ['update-manifest.json', 'update-manifest.json.sig'].map((n) => fs.readFileSync(path.join(dir, n)));
  const pub = execFileSync('git', ['show', 'HEAD:build/update-signing.pub'], { cwd: ROOT, encoding: 'utf8' });
  const m = JSON.parse(manifest);
  must(crypto.verify(null, manifest, pub, Buffer.from(signature.toString('utf8').trim(), 'base64')), `the manifest of ${m.version} is signed with the release key`);
  const file = path.join(dir, 'setup.exe');
  const bytes = fs.readFileSync(file);
  must(bytes.length === m.size && crypto.createHash('sha256').update(bytes).digest('hex') === m.sha256, `its installer is the signed one (${m.version})`);
  return { file, version: m.version };
}

async function run() {
  const [A, B] = [versionOf('dist-a'), versionOf('dist-b')];
  say(`${PRODUCT}: released → ${A} → ${B}`);

  // ── 1. from the released app ──
  const old = released();
  execFileSync(old.file, ['/S'], { timeout: 180000 });
  must(version() === old.version, `${old.version} is installed`);
  const first = await open();
  await first.page.evaluate(async () => {
    await window.gatecontrol.config.set('tunnel.autoConnect', false); // no tunnel on this machine
    await window.gatecontrol.config.set('app.theme', 'light');
    await window.gatecontrol.config.set('app.startMinimized', false); // the window is clicked later on
    await window.gatecontrol.config.set('app.checkInterval', 47);
  });
  const mine = await settings(first.page);
  must(mine.app.theme === 'light' && mine.app.checkInterval === 47 && mine.tunnel.autoConnect === false, 'its settings are changed');
  await first.browser.close();
  let pids = mains().map(idOf);
  must(pids.length === 1, `${old.version} runs`);
  // what core system/updater.js launchInstaller starts; the old app runs on meanwhile
  asPerson(installerOf('dist-a'), '--updated');
  say(`the installer of ${A} was started, ${old.version} still runs`);
  await arrived(A, pids);
  await endApp();

  // ── 2. by itself ──
  const { startMockServer } = require('./support/mock-server');
  const { setupWithApiKey, checkForUpdatesManually, updateBanner, updateInstallButton } = require('./support/ui');
  const mock = await startMockServer();
  const ca = path.join(fs.mkdtempSync(path.join(TEMP, 'gc-test-server-')), 'ca.pem');
  fs.writeFileSync(ca, mock.caPem);
  ps("[Environment]::SetEnvironmentVariable('NODE_EXTRA_CA_CERTS', $env:GC_FILE, 'User')", { GC_FILE: ca });
  const second = await open();
  const now = await settings(second.page);
  must(now.app.theme === 'light' && now.app.checkInterval === 47 && now.tunnel.autoConnect === false, `${A} has the settings of ${old.version}`);
  await setupWithApiKey(second.page, mock);
  // the other way round than it is now: after the update the state counts, not the settings
  await second.page.evaluate(async () => {
    await window.gatecontrol.config.set('app.startMinimized', true);
    await window.gatecontrol.config.set('tunnel.autoConnect', true);
    await window.gatecontrol.tunnel.disconnect();
  });
  must(visible(), `${A} shows its window, its VPN is off`);
  // the packed app opens something: a process of its own asks the desktop (core utils/desktop-open.js)
  await needDesktop();
  const took = await until('a page of the Windows settings opens from the app', () => second.page.evaluate(async () => {
    const start = performance.now();
    return await window.gatecontrol.shell.openExternal('ms-settings:notifications') === true && performance.now() - start;
  }), 90000);
  const again = [];
  for (let n = 0; n < 3; n++) again.push(await second.page.evaluate(async () => { const s = performance.now(); await window.gatecontrol.shell.openExternal('ms-settings:notifications'); return performance.now() - s; }));
  must(Math.max(took, ...again) < 5000, `a page of the Windows settings opens from the app, in ${[took, ...again].map(Math.round).join(', ')} ms`);
  await until('the process for it has ended', () => processes().every((p) => !/node\.mojom\.NodeService/.test(p.line)), 15000);
  for (const f of ['', 'resources', path.join('resources', 'app.asar')]) {
    const sddl = ps('(Get-Acl -LiteralPath $env:GC_FILE).Sddl', { GC_FILE: path.join(path.dirname(EXE), f) });
    must(!/\(A;[^)]*;(FA|0x1f01ff|0x1301bf|FW|GA|GW);;;(BU|WD|AU|IU)\)/.test(sddl), `nobody else can change ${f || 'the folder of the app'}`);
  }
  const manifest = fs.readFileSync(path.join(ROOT, 'dist-b', 'update-manifest.json'), 'utf8');
  const signature = fs.readFileSync(path.join(ROOT, 'dist-b', 'update-manifest.json.sig'), 'utf8').trim();
  const offer = JSON.parse(manifest);
  mock.setUpdate({ version: B, fileName: offer.fileName, manifest, signature, served: fs.readFileSync(installerOf('dist-b')) });
  await checkForUpdatesManually(second.page);
  await updateBanner(second.page).waitFor({ state: 'visible', timeout: 120000 });
  must((await updateBanner(second.page).textContent()).includes(B), `${A} offers ${B}`);
  const folder = path.join(process.env.ProgramFiles, `GateControl ${PRODUCT === 'pro' ? 'Pro' : 'Community'} Update`);
  const loaded = path.join(folder, offer.fileName);
  must(fs.existsSync(loaded) && fs.statSync(loaded).size === offer.size, `it is loaded into ${folder}`);
  const rights = ps('(Get-Acl -LiteralPath $env:GC_FILE).Sddl', { GC_FILE: folder });
  must(/^O:(BA|SY)/.test(rights) && /D:P/.test(rights) && !/\(A;[^)]*;(FA|0x1f01ff|0x1301bf|FW|GA|GW);;;(BU|WD|AU|IU)\)/.test(rights), `only administrators can change it: ${rights}`);
  pids = mains().map(idOf);
  must(pids.length === 1, `${A} runs`);
  await needDesktop();
  await updateInstallButton(second.page).click();
  say('„Installieren“ was clicked');
  await until(`${A} has ended by itself`, () => mains().every((p) => !pids.includes(idOf(p))), 60000);
  const lines = log().length;
  await arrived(B, pids);
  must(visible(), `${B} shows its window again`);
  must(!/Auto-Connect aktiv/.test(log().slice(lines)), `${B} leaves the VPN off`);
  await endApp();
  const third = await open();
  const last = await settings(third.page);
  must(last.app.theme === 'light' && last.app.checkInterval === 47 && last.server.url === mock.url, `${B} has all settings, also the server`);
  await endApp();

  // ── 3. by hand: the last page stays ──
  await needDesktop();
  asPerson(installerOf('dist-b'));
  await arrived(B, [], { page: true });
  must(!visible(), 'an ordinary start: in the background, as the settings say');
  await endApp();

  // ── 4. an update, and Windows does not let the app start: as if somebody says no to its question ──
  await updateRefused();
  await arrived(B, [], { page: true, updated: true });
  await endApp();

  await crash();
  await mock.close();
  say('done');
}

/** An update after which Windows does not let the app start: the installer waits on its last page. */
async function updateRefused() {
  const refuse = (on) => ps("Set-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System' ValidateAdminCodeSignatures $env:GC_ON -Type DWord", { GC_ON: on ? '1' : '0' });
  for (let n = 1; ; n++) {
    await needDesktop();
    const before = mains().map(idOf); // one may still run: the installer ends it
    asPerson(installerOf('dist-b'), '--updated');
    await until('the installer runs', () => installers().length > 0, 30000);
    refuse(true); // no rights for programs that are not signed for Windows: the app is one of them
    const seen = await until('the installer shows its last page', () => { const t = installerButton(); return mains().some((p) => !before.includes(idOf(p))) ? { runs: true } : t && /finish|fertig/i.test(t) && { button: t }; }, 180000);
    refuse(false);
    if (seen.button) { must(mains().length === 0, `the app was not started, „${seen.button}“ is there again`); return; }
    // Without an Explorer the installer starts the app itself, with its own rights (StdUtils, „fallback“): Windows asks nobody
    // then. That is as it should be, but not what is looked at here.
    if (desktopOf() || n === 3) throw new Error(`FAILED: the app was started although Windows refuses it (the Explorer ${desktopOf() ? 'runs' : 'has ended'}, try ${n})`);
    say('the Explorer ended meanwhile, the installer started the app itself: once more');
    await until('no installer is left', () => installers().length === 0, 60000);
    await endApp();
  }
}

/** The kill switch, for real: the firewall of this machine. What the machine needs itself is let through by a rule of its own. */
async function crash() {
  const [me, they, guid] = PRODUCT === 'pro' ? ['Pro', 'Community', 'aa07f3aa-9926-52f3-be30-dbe287d6b2ea'] : ['Community', 'Pro', 'c2dd862a-ec97-546e-8067-c1923aed53b2'];
  const ps5 = (script) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== 'psmodulepath'));
    return execFileSync(path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference='Stop'; ${script}`], { encoding: 'utf8', timeout: 90000, env }).trim();
  };
  const exit = require('../support/exit-window')(ps5);
  const blocked = () => ps5("@(Get-NetFirewallProfile -PolicyStore PersistentStore | Where-Object DefaultOutboundAction -eq 'Block').Count") === '3';
  const rules = () => Number(ps5(`@(Get-NetFirewallRule -PolicyStore PersistentStore | Where-Object DisplayName -like 'GateControl_${me}_KS_*').Count`));
  const beside = () => Number(ps5("@(Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*internet-freigeben.ps1*' }).Count"));
  const folder = path.join(process.env.ProgramFiles, `GateControl ${me} Notausgang`);
  const menu = path.join(process.env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  const entries = () => fs.readdirSync(menu).filter((n) => n.startsWith(`GateControl ${me} - `) && n.endsWith('.lnk'));
  const other = { rule: `GateControl_${they}_KS_Allow_Loopback`, key: `HKLM:\\Software\\${guid}`, exit: path.join(process.env.ProgramFiles, `GateControl ${they} Notausgang`) };
  const cleanOther = () => {
    ps5(`Get-NetFirewallRule -PolicyStore PersistentStore | Where-Object DisplayName -eq '${other.rule}' | Remove-NetFirewallRule; Remove-Item '${other.key}' -ErrorAction SilentlyContinue; Set-NetFirewallProfile -PolicyStore PersistentStore -All -DefaultOutboundAction Allow`);
    fs.rmSync(other.exit, { recursive: true, force: true });
  };
  const end = (p) => execFileSync('taskkill', ['/f', '/pid', String(p.pid)]);
  ps5("New-NetFirewallRule -PolicyStore PersistentStore -DisplayName 'gc-test keep' -Direction Outbound -Action Allow -Protocol Any | Out-Null");
  try {
    let { page, browser } = await open();
    const shuts = async () => {
      await page.evaluate(() => window.gatecontrol.tunnel.connect().catch(() => {})); // nobody answers, but the configuration is there then
      await page.evaluate(() => window.gatecontrol.killSwitch.toggle(true));
      await until('the kill switch blocks', () => blocked() && rules() > 0, 90000);
      await until('something runs beside the app', () => beside() === 1, 30000);
    };
    await shuts();
    must(entries().length === 1, `in the start menu: ${entries().join(', ')}`);
    const rights = ps('(Get-Acl -LiteralPath $env:GC_FILE).Sddl', { GC_FILE: path.join(folder, 'internet-freigeben.ps1') });
    must(!/\(A;[^)]*;(FA|0x1f01ff|0x1301bf|FW|GA|GW);;;(BU|WD|AU|IU)\)/.test(rights), `only administrators can change the script: ${rights}`);

    must(ps(`Test-Path 'HKLM:\\SOFTWARE\\GateControl ${me} Notausgang'`) === 'False', 'no installer is noted any more');

    const first = mains();
    must(first.length === 1, `${first.length} runs`);
    await browser.close().catch(() => {});
    end(first[0]);
    const back = await until('the app comes back by itself', () => { const m = mains(); return m.length === 1 && idOf(m[0]) !== idOf(first[0]) && m[0]; }, 90000);
    must(back.line.includes('--after-crash'), back.line);
    must(blocked(), 'it blocked all the time');
    await until('it says so in its window', visible, 90000);
    must(blocked() && mains().length === 1, 'it still blocks, one runs');
    await until('something runs beside it again', () => beside() >= 1, 30000);
    await sleep(5000);

    end(back);
    const w = await exit.window('', 90000);
    must(!!w && !w.off, `the second time it asks: ${w && w.text.join(' / ')}`);
    must(mains().length === 0, 'and does not start it again');
    exit.click(0);
    await until('the internet is free', () => !blocked() && rules() === 0, 60000);
    must(!!await exit.window('free again', 30000) || !!await exit.window('wieder frei', 1000), 'and it says so');
    exit.click(0);

    // the app is opened again: it does not block before the VPN stands; turned on again it does
    ({ page, browser } = await open());
    await sleep(15000);
    must(!blocked(), 'opened again: free until the VPN stands');
    await page.evaluate(() => window.gatecontrol.killSwitch.toggle(false));
    must(entries().length === 0, 'off: nothing in the start menu');
    await shuts();
    await browser.close().catch(() => {});

    // an update while it blocks, and the app does not start after it: the installer has noted itself as the script reads it, and as
    // long as its last page is there nobody is asked
    const key = `HKLM:\\SOFTWARE\\GateControl ${me} Notausgang`;
    await updateRefused();
    await sleep(30000);
    const noted = ps5(`$v = (Get-ItemProperty '${key}').Installer; $p = Get-Process -Id ([int]$v.Split(' ')[0]); '{0}|{1} {2}|{3}' -f $v, $p.Id, $p.StartTime.ToFileTimeUtc(), $p.ProcessName`).split('|');
    must(noted[0] === noted[1] && /Setup/.test(noted[2]), `the installer has noted itself: ${noted.join(' | ')}`);
    must(blocked(), 'its last page waits, and it blocks');
    const early = exit.seen();
    must(!early, `nobody is asked yet: ${early ? early.text.join(' / ') : 'no window'}`);
    must(mains().length === 0, 'and nothing runs');
    installerButton(true);
    await until('the app runs', () => mains().length === 1, 120000);
    await until('no installer is left', () => installers().length === 0, 60000);
    await sleep(20000);
    must(blocked(), 'after the update it still blocks');
    const asked = exit.seen();
    must(!asked, `nobody is asked: ${asked ? asked.text.join(' / ') : 'no window'}`);
    must(mains().length === 1, `one runs (${mains().length})`);
    must(ps(`Test-Path '${key}'`) === 'False', 'no installer is noted any more');

    // everything of it is ended, and it blocks: now it is uninstalled
    const uninstalled = async () => {
      ps5("Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*internet-freigeben.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }");
      for (const p of mains()) end(p);
      await until('nothing of it runs', () => processes().length === 0, 30000);
      must(blocked() && rules() > 0 && entries().length === 1, 'nothing runs, and it blocks');
      await needDesktop();
      execFileSync(path.join(DIR, `Uninstall ${pkg.build.productName}.exe`), ['/S'], { timeout: 120000 });
      await until('it is uninstalled', () => !fs.existsSync(EXE) && installers().length === 0, 120000);
      must(rules() === 0, 'no rule of the kill switch is left');
      must(!fs.existsSync(folder) && entries().length === 0, 'its folder and the entry in the start menu are gone');
    };
    await uninstalled();
    must(!blocked(), 'the internet is free');

    // the same while the kill switch of the other app blocks as well (its rule, its entry in the registry and its own way out stand
    // for it): its block stays. Without a way out of its own the internet is free: nobody is left without one
    for (const hasExit of [true, false]) {
      execFileSync(installerOf('dist-b'), ['/S'], { timeout: 180000 });
      await until('it is installed again', () => version() === versionOf('dist-b') && installers().length === 0, 120000);
      must(ps(`Test-Path '${key}'`) === 'False', 'a silent installer is not noted any more either');
      ({ page, browser } = await open());
      await shuts();
      await browser.close().catch(() => {});
      ps5(`New-NetFirewallRule -PolicyStore PersistentStore -DisplayName '${other.rule}' -Direction Outbound -Action Allow -LocalPort 65000 -Protocol UDP | Out-Null; New-Item -Force '${other.key}' | Out-Null; Set-ItemProperty '${other.key}' InstallLocation 'C:\\gc-test'`);
      if (hasExit) { fs.mkdirSync(other.exit); fs.writeFileSync(path.join(other.exit, 'internet-freigeben.ps1'), ''); }
      await uninstalled();
      must(blocked() === hasExit, hasExit ? 'the block of the other app stays' : 'the other app has no way out: the internet is free');
      must(ps5(`@(Get-NetFirewallRule -PolicyStore PersistentStore | Where-Object DisplayName -eq '${other.rule}').Count`) === '1', 'its rule is not touched');
      cleanOther();
    }

    if (!fs.existsSync(path.join(ROOT, 'dist-other'))) return;
    // ── 6. the real other app, as it is released, beside this one ──
    const them = released('dist-other');
    execFileSync(them.file, ['/S'], { timeout: 180000 });
    execFileSync(installerOf('dist-b'), ['/S'], { timeout: 180000 });
    await until('both are installed', () => version() === versionOf('dist-b') && installers().length === 0, 120000);
    const theirExe = path.join(process.env.ProgramFiles, `GateControl ${they} Client`, `GateControl ${they} Client.exe`);
    const theirRules = () => Number(ps5(`@(Get-NetFirewallRule -PolicyStore PersistentStore | Where-Object DisplayName -like 'GateControl_${they}_KS_*').Count`));
    const theirExit = require('../support/exit-window')(ps5, `GateControl ${they}`);
    const fromMenu = (dir) => require('node:child_process').spawn(path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', path.join(dir, 'internet-freigeben.ps1')], { stdio: 'ignore' });
    ({ page, browser } = await open());
    await shuts();
    await browser.close().catch(() => {});
    // the other one trusts no test server (it is a release): it gets the same configuration as a file
    const conf = (name) => path.join(process.env.APPDATA, name, 'wireguard', 'gatecontrol0.conf');
    const theirConf = conf(they === 'Pro' ? 'gatecontrol-client-pro' : 'gatecontrol-client');
    fs.mkdirSync(path.dirname(theirConf), { recursive: true });
    fs.copyFileSync(conf(pkg.name), theirConf);
    const their = await open(theirExe, PORT + 1);
    await their.page.evaluate(() => window.gatecontrol.killSwitch.toggle(true));
    await until('the other app blocks as well', () => theirRules() > 0 && rules() > 0 && blocked(), 90000);
    await until('each has its own beside it', () => beside() === 2, 60000);
    await their.browser.close().catch(() => {});
    ps5("Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*internet-freigeben.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }");
    execFileSync('taskkill', ['/f', '/im', path.basename(theirExe)]);
    for (const p of mains()) end(p);
    must(blocked() && rules() > 0 && theirRules() > 0, `both have crashed, both block: this one and the released ${them.version}`);

    fromMenu(folder);
    await exit.window('', 60000);
    exit.click(0);
    const still = await exit.window(`GateControl ${they}`, 30000);
    must(still?.buttons.length === 1, `unblocked here: ${still && still.text.join(' / ')}`);
    exit.click(0);
    must(blocked() && rules() === 0 && theirRules() > 0, 'the other app goes on blocking');

    ({ page, browser } = await open());
    await shuts();
    await browser.close().catch(() => {});
    must(theirRules() > 0, 'both block again');
    await uninstalled();
    must(blocked() && theirRules() > 0, 'uninstalled: the other app goes on blocking');

    fromMenu(other.exit);
    must(!!await theirExit.window('', 60000), 'the way out of the other app asks');
    theirExit.click(0);
    await until('the internet is free', () => !blocked() && theirRules() === 0, 60000);
  } finally {
    ps5("Get-NetFirewallRule -PolicyStore PersistentStore | Where-Object DisplayName -eq 'gc-test keep' | Remove-NetFirewallRule");
    cleanOther();
  }
}

function log() {
  for (const d of ['gatecontrol-client', 'gatecontrol-client-pro']) {
    const f = path.join(process.env.APPDATA || '', d, 'logs', 'main.log');
    if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8');
  }
  return '';
}

function report() {
  const show = (title, fn) => { try { console.log(`--- ${title}\n${fn()}`); } catch (e) { console.log(`--- ${title}: ${e.message.slice(0, 200)}`); } };
  show('version', () => version());
  show('processes', () => JSON.stringify(processes(), null, 1));
  show('installers', () => JSON.stringify(installers()));
  show('main.log', () => log().split('\n').slice(-60).join('\n'));
  show('events', () => ps("Get-WinEvent -FilterHashtable @{ LogName='Application'; StartTime=(Get-Date).AddMinutes(-15) } -ErrorAction SilentlyContinue | Where-Object { $_.Id -in 1000,1001 } | Select-Object -First 4 | ForEach-Object { '{0:HH:mm:ss} {1}' -f $_.TimeCreated, $_.Message }"));
}

/** Says what there is to see, then the end – before the job is stopped from outside, which would say nothing. */
const LIMIT_MS = 28 * 60000;
function ended(err) {
  console.error(err);
  report();
  process.exit(1);
}

const what = process.argv[2];
if (what === 'keys') keys();
else if (what === 'run') {
  setTimeout(() => ended(new Error(`FAILED: not done after ${LIMIT_MS / 60000} minutes`)), LIMIT_MS);
  run().then(() => process.exit(0), ended);
}
else { console.error('keys | run'); process.exit(2); }
