'use strict';

// For the tests: an ipcMain whose callers are the page of a window that the app knows (core ipc/sender.js checks that;
// who is refused is tested there and in ipc-sender.test.js).

const mainFrame = {};
const win = { isDestroyed: () => false, webContents: { mainFrame, send() {} } };
/** A message from the page of `w` itself. */
const from = (w = win) => ({ sender: w.webContents, senderFrame: w.webContents.mainFrame });
const trusted = (ipcMain) => ({ ...ipcMain, handle: (c, fn) => ipcMain.handle(c, (e, ...a) => fn({ ...(e || {}), ...from() }, ...a)), on: (c, fn) => ipcMain.on(c, (e, ...a) => fn({ ...(e || {}), ...from() }, ...a)) });

module.exports = { win, from, trusted };
