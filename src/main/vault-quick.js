/**
 * GateControl -- Vault quick search (Strg+Alt+P, mockup W2)
 *
 * A small frameless, always-on-top window over every program: type to find
 * an entry, Enter copies its password, Strg+B the user name, Strg+T the 2FA
 * code, Strg+O opens its website, Esc closes. While Vault is locked it asks
 * Windows Hello (when on) or for the master password. The global shortcut is
 * registered only while the server offers Vault (VaultService
 * status().state === 'available').
 *
 * Windows Hello (vault-quick:hello): while its dialog is open the window is
 * not always-on-top (it would cover the dialog) and does not hide on blur
 * (the dialog takes the focus); afterwards it comes back to the front.
 *
 * The window has its own preload (vault-quick-preload.js) that exposes only
 * what it needs (status, unlock, the list, copy, 2FA code, open a website);
 * contextIsolation and sandbox like the main window. Its content is hidden
 * from screen capture. Electron objects are passed in (tests use fakes).
 */

'use strict';

const { guardIpc } = require('@gatecontrol/client-core/src/ipc/sender');

/** What its page may ask of the handlers of the main window. */
const CHANNELS = new Set(['vault:status', 'vault:unlock', 'vault:unlockRemembered', 'vault:entries', 'vault:copy', 'vault:totp', 'vault:touch', 'shell:open-external']);

const ACCELERATOR = 'Control+Alt+P';
const WIDTH = 640;
const HEIGHT = 440;
// Auto-lock "immediately": how long after the quick search hides (the copied password still has to be pasted).
const HIDDEN_LOCK_MS = 30 * 1000;

/**
 * @param {object} o
 * @param {Function} o.BrowserWindow
 * @param {object} o.globalShortcut
 * @param {object} o.screen
 * @param {object} o.ipcMain
 * @param {object} o.vault - VaultService
 * @param {string} o.preload - path of vault-quick-preload.js
 * @param {string} o.html - path of vault-quick.html
 * @param {() => 'dark'|'light'} o.getTheme
 * @param {() => string} o.getLocale
 * @param {(url: string) => boolean} [o.isWindowUrl] - may the window load this URL
 * @param {object} o.log
 * @param {string} [o.accelerator]
 * @param {boolean} [o.sandbox] - like the main window (false)
 * @param {() => boolean} [o.isMainVisible] - is the main window on screen
 * @param {number} [o.hiddenLockMs] - auto-lock "immediately": lock this long after the quick search hides while the
 *   main window is not on screen either (the clipboard is cleared after 30 s, a copy must still be pasted)
 */
function setupVaultQuick({
  BrowserWindow, globalShortcut, screen, ipcMain: electronIpc, vault, preload, html, getTheme, getLocale, log,
  accelerator = ACCELERATOR, sandbox = false, isMainVisible = () => false, hiddenLockMs = HIDDEN_LOCK_MS,
}) {
  let win = null;
  let lockTimer = null;
  let registered = false;
  let started = false;
  let quitting = false;
  let prompting = false;

  const bg = () => (getTheme() === 'light' ? '#FFFFFF' : '#161B22');

  function create() {
    win = new BrowserWindow({
      width: WIDTH,
      height: HEIGHT,
      show: false,
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      backgroundColor: bg(),
      title: 'GateControl Vault',
      webPreferences: {
        preload,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox,
        spellcheck: false,
      },
    });
    if (typeof win.setAlwaysOnTop === 'function') win.setAlwaysOnTop(true, 'pop-up-menu');
    if (typeof win.setContentProtection === 'function') win.setContentProtection(true);
    const wc = win.webContents;
    if (wc) {
      if (typeof wc.setWindowOpenHandler === 'function') wc.setWindowOpenHandler(() => ({ action: 'deny' }));
      wc.on('will-navigate', (e) => e.preventDefault());
    }
    win.on('blur', () => { if (!prompting) hide(); });
    win.on('close', (e) => {
      if (quitting) return;
      e.preventDefault();
      hide();
    });
    win.on('closed', () => { win = null; });
    win.loadFile(html);
  }

  function place() {
    try {
      const point = screen.getCursorScreenPoint();
      const area = screen.getDisplayNearestPoint(point).workArea;
      const x = Math.round(area.x + (area.width - WIDTH) / 2);
      const y = Math.round(area.y + Math.max(40, area.height * 0.22));
      win.setBounds({ x, y, width: WIDTH, height: HEIGHT });
    } catch (err) {
      log.debug(`Vault quick search: placing failed: ${err.message}`);
    }
  }

  function cancelLock() {
    if (lockTimer) clearTimeout(lockTimer);
    lockTimer = null;
  }

  /** Auto-lock "immediately" counts the quick search as a window too: once it is gone and the main window is not on
   * screen, Vault locks (after the time a copied password needs to be pasted). */
  function lockWhenHidden() {
    cancelLock();
    let minutes = null;
    try { minutes = vault.settings().autoLockMinutes; } catch { /* no settings */ }
    if (minutes !== 0) return;
    lockTimer = setTimeout(() => {
      lockTimer = null;
      if (win && !(typeof win.isDestroyed === 'function' && win.isDestroyed()) && win.isVisible()) return;
      if (!isMainVisible()) vault.windowHidden();
    }, hiddenLockMs);
    if (lockTimer.unref) lockTimer.unref();
  }

  function show() {
    cancelLock();
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) create();
    place();
    if (typeof win.setBackgroundColor === 'function') win.setBackgroundColor(bg());
    const payload = { theme: getTheme(), locale: getLocale() };
    const send = () => { try { win.webContents.send('vault-quick:show', payload); } catch { /* closed */ } };
    if (typeof win.webContents.isLoading === 'function' && win.webContents.isLoading()) win.webContents.once('did-finish-load', send);
    else send();
    win.show();
    win.focus();
  }

  function hide() {
    if (win && !(typeof win.isDestroyed === 'function' && win.isDestroyed()) && win.isVisible()) {
      try { win.webContents.send('vault-quick:hide'); } catch { /* closed */ }
      win.hide();
      lockWhenHidden();
    }
  }

  function toggle() {
    if (win && !(typeof win.isDestroyed === 'function' && win.isDestroyed()) && win.isVisible()) hide();
    else show();
  }

  /** Shortcut only while the server offers Vault. */
  function sync(st) {
    const want = started && !!st && st.state === 'available';
    if (want && !registered) {
      try {
        registered = globalShortcut.register(accelerator, toggle) === true;
      } catch (err) {
        registered = false;
        log.warn(`Vault quick search: ${accelerator} not registered: ${err.message}`);
      }
      if (!registered) log.warn(`Vault quick search: ${accelerator} is taken by another program`);
    } else if (!want && registered) {
      try { globalShortcut.unregister(accelerator); } catch { /* gone */ }
      registered = false;
      hide();
    }
  }

  const ipcMain = guardIpc(electronIpc, () => win, { log });
  const onState = (st) => sync(st);
  const onHide = () => hide();
  const alive = () => win && !(typeof win.isDestroyed === 'function' && win.isDestroyed());

  /** Windows Hello from the quick search (its own page only) → { ok, status } | { ok: false, code }. */
  async function onHello() {
    if (!alive()) return { ok: false, code: 'invalid' };
    if (typeof vault.unlockHello !== 'function') return { ok: false, code: 'hello_off' };
    if (prompting) return { ok: false, code: 'busy' };
    prompting = true;
    cancelLock();
    try { win.setAlwaysOnTop(false); } catch { /* closed */ }
    try {
      return { ok: true, status: await vault.unlockHello() };
    } catch (err) {
      return { ok: false, code: (err && err.code) || 'failed' };
    } finally {
      prompting = false;
      if (alive()) {
        try { win.setAlwaysOnTop(true, 'pop-up-menu'); } catch { /* closed */ }
        if (win.isVisible()) { win.show(); win.focus(); }
      }
    }
  }

  return {
    start() {
      if (started) return;
      started = true;
      vault.on('state', onState);
      ipcMain.on('vault-quick:hide', onHide);
      if (typeof electronIpc.handle === 'function') ipcMain.handle('vault-quick:hello', onHello);
      sync(vault.status());
    },
    stop() {
      cancelLock();
      started = false;
      quitting = true;
      vault.removeListener('state', onState);
      ipcMain.removeListener('vault-quick:hide', onHide);
      if (typeof electronIpc.removeHandler === 'function') ipcMain.removeHandler('vault-quick:hello');
      sync(null);
      if (win && !(typeof win.isDestroyed === 'function' && win.isDestroyed())) win.destroy();
      win = null;
    },
    toggle,
    show,
    hide,
    isRegistered: () => registered,
    helloPrompting: () => prompting,
    /** Its window for the channels its preload calls (vault-quick-preload.js), else null. */
    windowFor: (channel) => (CHANNELS.has(channel) ? win : null),
    window: () => win,
  };
}

module.exports = { setupVaultQuick, ACCELERATOR };
