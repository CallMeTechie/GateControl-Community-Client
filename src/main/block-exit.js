'use strict';

/**
 * GateControl – the kill switch goes on blocking when the app crashes; this is the way out of it.
 *
 *   const exit = createBlockExit({ log, lang });
 *   exit.blocks(true | false)   the kill switch blocks now, or not any more: as long as it does, Windows' own PowerShell runs beside
 *                               the app (resources/notausgang/internet-freigeben.ps1 -Watch). Ends the app while it blocks, that
 *                               starts it once more (--after-crash), and when that does not work it asks.
 *   exit.watching               it is there: whoever ends because of an error need not see to the block
 *   exit.wanted(true | false)   the person has the kill switch on, or off: the script lies in a folder of its own below „Program
 *                               Files“ that only administrators can change, and in the start menu. It is there for everybody on
 *                               the PC: both go only when nobody has the kill switch on any more (a file per person, MARK) and
 *                               it does not block. While it blocks, what is missing is put back.
 *   exit.freedAt()              → when somebody has lifted the block with it (ms), or null
 *
 *   crashed({ … })              → did the app end while it blocked, and nobody meant it?
 *
 * The folder is not the one of the app: it is also there when the app is broken or an update has failed. The uninstaller
 * lifts the block first, and then removes the folder and the entry (scripts/installer.nsh).
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const FOLDER = 'GateControl Community Notausgang';
const SCRIPT = 'internet-freigeben.ps1';
const FREED = 'freigegeben.txt';
const FAILED = 'fehler.txt';
const MARK = /^an-[0-9a-f]{16}\.txt$/;
// scripts/installer.nsh removes both
const ENTRIES = { de: 'GateControl Community - Internet freigeben.lnk', en: 'GateControl Community - Unblock internet.lnk' };
const AFTER_CRASH = '--after-crash';
const AGAIN_MS = 60000;

const ARGS = (file) => ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file];
const HIDDEN = (file) => ['-WindowStyle', 'Hidden', ...ARGS(file)];

/**
 * Starts a program that goes on when the app is gone → { kill(), 'exit' }. child_process cannot do that here: what it starts as
 * `detached` has no console, and PowerShell ends at once then; everything else Windows ends together with the app.
 */
function startApart(exe, args, env) {
  // koffi gehört core, nicht dieser App
  const koffi = require(require.resolve('koffi', { paths: [path.dirname(require.resolve('@gatecontrol/client-core/package.json'))] }));
  const { systemDll } = require('@gatecontrol/client-core/src/utils/windows-paths');
  const k = koffi.load(systemDll('kernel32.dll'));
  const SI = koffi.struct({
    cb: 'uint32_t', r1: 'void *', desktop: 'void *', title: 'void *', x: 'uint32_t', y: 'uint32_t', w: 'uint32_t', h: 'uint32_t', cx: 'uint32_t', cy: 'uint32_t',
    fill: 'uint32_t', flags: 'uint32_t', show: 'uint16_t', r2: 'uint16_t', r3: 'void *', stdin: 'void *', stdout: 'void *', stderr: 'void *',
  });
  const PI = koffi.struct({ process: 'intptr_t', thread: 'intptr_t', pid: 'uint32_t', tid: 'uint32_t' });
  const create = k.func('__stdcall', 'CreateProcessW', 'bool', ['const char16_t *', 'void *', 'void *', 'void *', 'bool', 'uint32_t', 'void *', 'void *', koffi.pointer(SI), koffi.out(koffi.pointer(PI))]);
  const close = k.func('bool __stdcall CloseHandle(intptr_t h)');
  const end = k.func('bool __stdcall TerminateProcess(intptr_t h, uint32_t code)');
  const wait = k.func('uint32_t __stdcall WaitForSingleObject(intptr_t h, uint32_t ms)');
  const lastError = k.func('uint32_t __stdcall GetLastError()');
  // no quote can be in a path of Windows
  const line = Buffer.from(`${[exe, ...args].map((a) => `"${a}"`).join(' ')}\0`, 'utf16le');
  const vars = Buffer.from(`${Object.entries(env).map(([n, v]) => `${n}=${v}`).sort((a, b) => (a.toUpperCase() < b.toUpperCase() ? -1 : 1)).join('\0')}\0\0`, 'utf16le');
  const pi = {};
  // CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT; it inherits nothing
  if (!create(exe, line, null, null, false, 0x08000400, vars, null, { cb: koffi.sizeof(SI) }, pi)) throw new Error(`CreateProcess: ${lastError()}`);
  close(pi.thread);
  const c = new EventEmitter();
  let open = true;
  const timer = setInterval(() => { if (wait(pi.process, 0) !== 0x102) over(); }, 2000);
  timer.unref();
  function over() {
    if (!open) return;
    open = false;
    clearInterval(timer);
    close(pi.process);
    c.emit('exit', null);
  }
  c.pid = pi.pid;
  c.kill = () => { if (open) { end(pi.process, 1); over(); } };
  return c;
}

function parts() {
  const { adminDir } = require('@gatecontrol/client-core/src/utils/admin-dir');
  const { systemExe, programData, programFolders, powershellEnv } = require('@gatecontrol/client-core/src/utils/windows-paths');
  const { app, shell } = require('electron');
  return {
    platform: process.platform,
    folder: () => adminDir(FOLDER),
    made: () => fs.existsSync(path.join(programFolders()[0], FOLDER)),
    person: () => app.getPath('userData'),
    menu: () => path.join(programData(), 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    source: () => path.join(app.isPackaged ? path.join(process.resourcesPath, 'resources') : path.join(__dirname, '..', '..', 'resources'), 'notausgang', SCRIPT),
    powershell: () => systemExe('powershell'),
    env: powershellEnv,
    link: (file, to) => shell.writeShortcutLink(file, fs.existsSync(file) ? 'replace' : 'create', to),
    start: startApart,
  };
}

/**
 * @param {object} o
 * @param {object} o.log
 * @param {() => string} o.lang - 'de' | 'en'
 * @param {object} [o.os] - tests
 */
function createBlockExit({ log, lang, os = parts(), again = AGAIN_MS }) {
  const on = os.platform === 'win32';
  let child = null;
  let shut = false;
  let timer = null;
  let keep = null;
  let off = false; // turned off while it still blocks: removed afterwards

  /** The script in its folder, as this version brings it → its path */
  function place() {
    const file = path.join(os.folder(), SCRIPT);
    const text = fs.readFileSync(os.source());
    let there = null;
    try { there = fs.readFileSync(file); } catch { /* not yet */ }
    if (!there || !there.equals(text)) fs.writeFileSync(file, text);
    return file;
  }

  function entry(file) {
    const wanted = ENTRIES[lang()] || ENTRIES.en;
    for (const name of Object.values(ENTRIES)) if (name !== wanted) fs.rmSync(path.join(os.menu(), name), { force: true });
    os.link(path.join(os.menu(), wanted), { target: os.powershell(), args: HIDDEN(`"${file}"`).join(' '), description: 'GateControl Community', icon: os.icon?.(), iconIndex: 0 });
  }

  const entries = () => Object.values(ENTRIES).map((name) => path.join(os.menu(), name));
  const mark = () => path.join(os.folder(), `an-${crypto.createHash('sha256').update(os.person()).digest('hex').slice(0, 16)}.txt`);

  /** As long as it blocks, the entry is there, whoever removes it */
  function keepEntry() {
    try { if (!entries().some((f) => fs.existsSync(f)) || !fs.existsSync(path.join(os.folder(), SCRIPT))) entry(place()); } catch (err) { log.error('Kill switch: the way out could not be made:', err.message); }
  }

  function remove() {
    off = false;
    if (!os.made()) return;
    const dir = os.folder();
    fs.rmSync(mark(), { force: true });
    if (fs.readdirSync(dir).some((name) => MARK.test(name))) return;
    for (const file of entries()) fs.rmSync(file, { force: true });
    for (const name of [SCRIPT, FREED, FAILED]) fs.rmSync(path.join(dir, name), { force: true });
  }
  function tryRemove() { try { remove(); } catch (err) { log.error('Kill switch: the way out could not be removed:', err.message); } }

  function start() {
    clearTimeout(timer);
    timer = null;
    if (!shut || child) return;
    let c;
    try {
      c = os.start(os.powershell(), [...ARGS(place()), '-Watch'], os.env());
    } catch (err) { log.error('Kill switch: nobody watches over the app:', err.message); later(); return; }
    child = c;
    const gone = (why) => {
      if (child !== c) return;
      child = null;
      log.warn(`Kill switch: what watches over the app has ended (${why})`);
      later();
    };
    c.once('exit', (code) => gone(code));
  }
  function later() {
    if (!shut || timer) return;
    timer = setTimeout(start, again);
    timer.unref?.();
  }

  return {
    get watching() { return !!child; },
    blocks(is) {
      if (!on || shut === is) return;
      shut = is;
      if (is) {
        keepEntry();
        keep = setInterval(keepEntry, again);
        keep.unref?.();
        start();
        return;
      }
      clearInterval(keep);
      clearTimeout(timer);
      timer = null;
      const c = child;
      child = null;
      if (c) try { c.kill(); } catch { /* it has just ended */ }
      if (off) tryRemove();
    },
    wanted(is) {
      if (!on) return;
      off = !is && shut;
      if (off) return;
      if (!is) { tryRemove(); return; }
      try {
        entry(place());
        fs.writeFileSync(mark(), '');
      } catch (err) { log.error('Kill switch: the way out could not be made:', err.message); }
    },
    freedAt() {
      if (!on || !os.made()) return null;
      try { return Date.parse(fs.readFileSync(path.join(os.folder(), FREED), 'utf8').trim()) || null; } catch { return null; }
    },
  };
}

/**
 * The kill switch writes down that it blocks (core system/killswitch.js) and takes that away when it opens.
 * @param {object} o
 * @param {string} o.stateFile
 * @param {boolean} o.wanted - the setting
 * @param {boolean} o.withWindows - Windows has ended the app: signing out, shutting down
 * @param {number|null} o.freedAt - somebody has lifted it since
 */
function crashed({ stateFile, wanted, withWindows, freedAt = null }) {
  if (!wanted || withWindows) return false;
  try {
    const s = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    return s.blocking !== false && !(freedAt && freedAt >= (Date.parse(s.updatedAt) || 0));
  } catch (err) { return err.code !== 'ENOENT'; } // not readable: it may block
}

module.exports = { createBlockExit, startApart, crashed, AFTER_CRASH, FOLDER, SCRIPT, FREED, ENTRIES, MARK };
