'use strict';

// A real update of the installed app on Windows – nothing of it is a fake (no app-hooks.js, no stub of the updater):
//
//   node test/e2e/real-update.js keys      a throwaway signing key for the two test builds (never committed, never uploaded)
//   node test/e2e/real-update.js run       needs dist-a and dist-b: two installers of this tree, A older than B, signed by it
//
//   1. the released app is installed and runs; the installer of A is started the way that app does it → A runs, one process,
//      the settings are there
//   2. A finds B at a test server (https, signed manifest), loads it into its folder, checks it, starts it → B runs, the same
//
// The window is driven through Chromium's own debugging port. Two things differ from a release, both only in the test builds: the public
// key, and the fuse that lets NODE_EXTRA_CA_CERTS name the certificate of the test server.
// For a machine of its own (CI): it installs, ends processes and leaves the app behind. Elevated.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const pkg = require(path.join(ROOT, 'package.json'));
const PRODUCT = /\bpro\b/i.test(pkg.build.productName) ? 'pro' : 'community';
const TEMP = process.env.RUNNER_TEMP || require('node:os').tmpdir();
const KEY_FILE = path.join(TEMP, 'gc-test-signing-key.pem');
const PUB_FILE = path.join(ROOT, 'build', 'update-signing.pub');
const REPO = process.env.GITHUB_REPOSITORY;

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
const ps = (script, env = {}) => execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference='Stop'; ${script}`], { encoding: 'utf8', env: { ...process.env, ...env } }).trim();
const list = (script, env) => { const t = ps(`ConvertTo-Json -Compress -Depth 3 @(${script})`, env); return t ? JSON.parse(t) : []; };
const version = () => { if (!fs.existsSync(EXE)) return null; try { return ps('(Get-Item -LiteralPath $env:GC_FILE).VersionInfo.ProductVersion', { GC_FILE: EXE }).split('.').slice(0, 3).join('.'); } catch { return null; } };
/** Processes of the installed app; main: not the ones Chromium starts itself. */
const processes = () => list("Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $env:GC_FILE } | Select-Object ProcessId, ParentProcessId, CommandLine", { GC_FILE: EXE })
  .map((p) => ({ pid: p.ProcessId, main: !/ --type=/.test(p.CommandLine || ''), line: p.CommandLine }));
const mains = () => processes().filter((p) => p.main);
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

// ── The app, with its window ──
const PORT = 9333;
async function open(env = {}) {
  const { chromium } = require('@playwright/test');
  // The sandbox of the GPU process does not start on the CI machine (see installer-smoke.ps1)
  const child = spawn(EXE, ['--disable-gpu-sandbox', `--remote-debugging-port=${PORT}`], { detached: true, stdio: 'ignore', env: { ...process.env, ...env } });
  child.unref();
  const browser = await until('the window can be reached', () => chromium.connectOverCDP(`http://127.0.0.1:${PORT}`).catch(() => null), 60000);
  const page = await until('the page of the app is there', async () => {
    for (const c of browser.contexts()) for (const p of c.pages()) if (await p.evaluate(() => !!globalThis.gatecontrol).catch(() => false)) return p;
    return null;
  }, 30000);
  return { browser, page };
}
const settings = (page) => page.evaluate(() => window.gatecontrol.config.getAll());

/** After an installer was started: the new version is there and runs, once. */
async function arrived(want, before) {
  await until(`the files are those of ${want}`, () => version() === want, 180000);
  // its last page: „run“ is ticked, somebody has to press the button
  const button = await until('the installer shows its last page', () => { const t = installerButton(); return t && /finish|fertig/i.test(t) && t; }, 120000);
  must(mains().length === 0, `the files are those of ${want}; „${button}“ is waiting, nothing runs`);
  installerButton(true);
  await until('no installer is left', () => installers().length === 0, 60000);
  const running = await until('the app was started again by the installer', () => { const m = mains(); return m.length && m; }, 60000);
  must(running.every((p) => !before.includes(p.pid)), 'it is a new process');
  say(`     ${running.map((p) => p.line).join(' | ')}`);
  await sleep(20000);
  const later = mains();
  must(later.length === 1, `after 20 s exactly one runs (${later.length})`);
  must(later[0].pid === running[0].pid, 'it is still the same one');
}

function only(dir, re) {
  const f = fs.readdirSync(path.join(ROOT, dir)).filter((n) => re.test(n));
  if (f.length !== 1) throw new Error(`${dir}: ${f.length} files`);
  return path.join(ROOT, dir, f[0]);
}
const installerOf = (dir) => only(dir, /Setup.*\.exe$/);
const versionOf = (dir) => JSON.parse(fs.readFileSync(path.join(ROOT, dir, 'update-manifest.json'), 'utf8')).version;

async function released() {
  const api = async (p, accept) => {
    const r = await fetch(`https://api.github.com/repos/${REPO}/${p}`, { headers: { accept, ...(process.env.GH_TOKEN ? { authorization: `Bearer ${process.env.GH_TOKEN}` } : {}) } });
    if (!r.ok) throw new Error(`GitHub: ${r.status}`);
    return r;
  };
  const rel = await (await api('releases/latest', 'application/vnd.github+json')).json();
  const get = async (name) => Buffer.from(await (await api(`releases/assets/${rel.assets.find((a) => a.name === name).id}`, 'application/octet-stream')).arrayBuffer());
  const [manifest, signature] = [await get('update-manifest.json'), await get('update-manifest.json.sig')];
  const pub = execFileSync('git', ['show', 'HEAD:build/update-signing.pub'], { cwd: ROOT, encoding: 'utf8' });
  must(crypto.verify(null, manifest, pub, Buffer.from(signature.toString('utf8').trim(), 'base64')), `the manifest of ${rel.tag_name} is signed with the release key`);
  const m = JSON.parse(manifest);
  const bytes = await get(m.fileName);
  must(crypto.createHash('sha256').update(bytes).digest('hex') === m.sha256, `its installer is the signed one (${m.version})`);
  const file = path.join(TEMP, m.fileName);
  fs.writeFileSync(file, bytes);
  return { file, version: m.version };
}

async function run() {
  const [A, B] = [versionOf('dist-a'), versionOf('dist-b')];
  say(`${PRODUCT}: released → ${A} → ${B}`);

  // ── 1. from the released app ──
  const old = await released();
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
  let pids = mains().map((p) => p.pid);
  must(pids.length === 1, `${old.version} runs`);
  // core services/updater.js launchInstaller
  spawn(installerOf('dist-a'), ['--updated'], { cwd: path.join(process.env.SystemRoot, 'System32'), detached: true, stdio: 'ignore', windowsHide: false }).unref();
  say(`the installer of ${A} was started, ${old.version} still runs`);
  await arrived(A, pids);
  await endApp();

  // ── 2. by itself ──
  const { startMockServer } = require('./support/mock-server');
  const { setupWithApiKey, checkForUpdatesManually, updateBanner, updateInstallButton } = require('./support/ui');
  const mock = await startMockServer();
  const ca = path.join(TEMP, 'gc-test-server.pem');
  fs.writeFileSync(ca, mock.caPem);
  const second = await open({ NODE_EXTRA_CA_CERTS: ca });
  const now = await settings(second.page);
  must(now.app.theme === 'light' && now.app.checkInterval === 47 && now.tunnel.autoConnect === false, `${A} has the settings of ${old.version}`);
  await setupWithApiKey(second.page, mock);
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
  pids = mains().map((p) => p.pid);
  must(pids.length === 1, `${A} runs`);
  await updateInstallButton(second.page).click();
  say('„Installieren“ was clicked');
  await until(`${A} has ended by itself`, () => mains().every((p) => !pids.includes(p.pid)), 60000);
  await arrived(B, pids);
  await endApp();
  const third = await open({ NODE_EXTRA_CA_CERTS: ca });
  const last = await settings(third.page);
  must(last.app.theme === 'light' && last.app.checkInterval === 47 && last.server.url === mock.url, `${B} has all settings, also the server`);
  await endApp();
  await mock.close();
  say('done');
}

/** Does the released app run on this machine the way Windows starts it, without a switch – and if not, why? */
async function probe() {
  const old = await released();
  execFileSync(old.file, ['/S'], { timeout: 180000 });
  console.log(ps("whoami; (Get-Process -Id $PID).SessionId; query session; Get-Process explorer -ErrorAction SilentlyContinue | Select-Object Id, SessionId | Out-String; (Get-CimInstance Win32_VideoController).Name; [Environment]::UserInteractive; (Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System').EnableLUA"));
  const out = (name) => path.join(TEMP, `probe-${name}.txt`);
  const ways = {
    plain: () => spawn(EXE, [], { detached: true, stdio: ['ignore', fs.openSync(out('plain'), 'a'), fs.openSync(out('plain'), 'a')], env: { ...process.env, ELECTRON_ENABLE_LOGGING: '1' } }),
    switch: () => spawn(EXE, ['--disable-gpu-sandbox'], { detached: true, stdio: 'ignore' }),
    explorer: () => spawn('explorer.exe', [EXE], { detached: true, stdio: 'ignore' }),
    task: () => ps("$a = New-ScheduledTaskAction -Execute $env:GC_FILE; $p = New-ScheduledTaskPrincipal -UserId (whoami) -LogonType Interactive -RunLevel Highest; Register-ScheduledTask -TaskName gcprobe -Action $a -Principal $p -Force | Out-Null; Start-ScheduledTask gcprobe", { GC_FILE: EXE }),
  };
  for (const [name, start] of Object.entries(ways)) {
    try { start(); } catch (e) { say(`${name}: ${e.message.slice(0, 300)}`); continue; }
    const seen = [];
    for (let i = 0; i < 8; i++) { await sleep(2500); seen.push(processes().length); }
    say(`${name}: processes ${seen.join(' ')}`);
    if (fs.existsSync(out(name))) console.log(fs.readFileSync(out(name), 'utf8').split('\n').filter((l) => /FATAL|ERROR|gpu/i.test(l)).slice(-12).join('\n'));
    await endApp().catch(() => {});
  }
}

function report() {
  const show = (title, fn) => { try { console.log(`--- ${title}\n${fn()}`); } catch (e) { console.log(`--- ${title}: ${e.message.slice(0, 200)}`); } };
  show('version', () => version());
  show('processes', () => JSON.stringify(processes(), null, 1));
  show('installers', () => JSON.stringify(installers()));
  for (const d of ['gatecontrol-client', 'gatecontrol-client-pro']) {
    const f = path.join(process.env.APPDATA || '', d, 'logs', 'main.log');
    if (fs.existsSync(f)) show('main.log', () => fs.readFileSync(f, 'utf8').split('\n').slice(-60).join('\n'));
  }
  show('events', () => ps("Get-WinEvent -FilterHashtable @{ LogName='Application'; StartTime=(Get-Date).AddMinutes(-15) } -ErrorAction SilentlyContinue | Where-Object { $_.Id -in 1000,1001 } | Select-Object -First 4 | ForEach-Object { $_.Message }"));
}

const what = process.argv[2];
if (what === 'keys') keys();
else if (what === 'run') run().then(() => process.exit(0), (err) => { console.error(err); report(); process.exit(1); });
else if (what === 'probe') probe().then(() => process.exit(0), (err) => { console.error(err); report(); process.exit(1); });
else { console.error('keys | run'); process.exit(2); }
