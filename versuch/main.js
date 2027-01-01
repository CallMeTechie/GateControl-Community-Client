'use strict';
// Probe: in welchem Programm und mit welchen Rechten öffnet sich eine Datei oder ein Link, wenn die App es anstößt?
const { app, shell } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const dir = process.env.GC_PROBE;
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
const COM = '$e=[Type]::Missing; $w=(New-Object -ComObject Shell.Application).Windows(); $h=0; $d=$w.FindWindowSW(0,$e,8,[ref]$h,1); $d.Document.Application.ShellExecute($env:GC_TARGET,"","","open",1)';
app.whenReady().then(async () => {
  const file = (n) => { const f = `${dir}\\${n}.gcprobe`; fs.writeFileSync(f, 'x'); return f; };
  const ps = (target) => spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', COM], { env: { ...process.env, GC_TARGET: target }, stdio: 'inherit' });
  const odd = 'a, b & c (1) %25 %TEMP% ä';
  const runs = {
    'openPath': () => shell.openPath(file('openPath')),
    'openExternal': () => shell.openExternal('gcprobe:openExternal'),
    'explorer.exe': () => { spawn('explorer.exe', [file('explorer')], { detached: true, stdio: 'ignore' }).unref(); },
    'explorer.exe odd name': () => { spawn('explorer.exe', [`"${file(`explorer ${odd}`)}"`], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref(); },
    'desktop': () => { ps(file('desktop')); },
    'desktop odd name': () => { ps(file(`desktop ${odd}`)); },
    'desktop link': () => { ps('gcprobe:desktoplink'); },
    'txt': () => { fs.writeFileSync(`${dir}\\x.txt`, 'x'); return shell.openPath(`${dir}\\x.txt`); },
    'https': () => shell.openExternal('https://example.invalid/'),
  };
  for (const [name, run] of Object.entries(runs)) {
    let r;
    try { r = await run(); } catch (e) { r = e.message; }
    console.log(`${name}: ${r === undefined ? '' : JSON.stringify(r)}`);
    await wait(6000);
  }
  app.exit(0);
});
