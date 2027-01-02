'use strict';

/**
 * Remembers the size of the main window for the next start, not the one of a
 * maximized window. It is saved once the pulling has stopped, and when the
 * window goes away. When the settings file cannot be written just now (on
 * Windows a virus scanner may hold it), only the size is not remembered: an
 * error here would end the start of the app.
 */
function rememberSize(win, { store, log, delay = 400 }) {
	let timer = null;
	let size = null;
	const save = () => {
		clearTimeout(timer);
		if (!size) return;
		const [width, height] = size;
		size = null;
		try {
			store.set('app.windowSize', { width, height });
		} catch (err) {
			log.warn(`The size of the window was not saved: ${err.message}`);
		}
	};
	win.on('resize', () => {
		if (win.isMaximized() || win.isFullScreen()) return;
		size = win.getSize();
		clearTimeout(timer);
		timer = setTimeout(save, delay);
	});
	win.on('hide', save);
	win.on('close', save);
}

module.exports = { rememberSize };
