'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { rememberSize } = require('../src/main/window-size');

const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

function setup({ fails = 0, delay = 20 } = {}) {
	const win = new EventEmitter();
	Object.assign(win, { size: [1000, 700], max: false, getSize: () => win.size, isMaximized: () => win.max, isFullScreen: () => false });
	const saved = [];
	const warned = [];
	const store = {
		set: (key, value) => {
			if (fails-- > 0) throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
			saved.push([key, value]);
		},
	};
	rememberSize(win, { store, log: { warn: (m) => warned.push(m) }, delay });
	return { win, saved, warned };
}

describe('the size of the main window', () => {
	it('is saved once, after the pulling; not the one of a maximized window', async () => {
		const { win, saved } = setup();
		for (let i = 0; i < 30; i++) { win.size = [1000 + i, 700]; win.emit('resize'); }
		win.size = [1920, 1080];
		win.max = true;
		win.emit('resize');
		assert.deepEqual(saved, []);
		await wait(60);
		assert.deepEqual(saved, [['app.windowSize', { width: 1029, height: 700 }]]);
	});

	it('a settings file that cannot be written is no error; the next size is saved', async () => {
		const { win, saved, warned } = setup({ fails: 1 });
		win.emit('resize');
		await wait(60); // an error in the timer would fail this test
		assert.match(warned.join(), /EPERM/);
		win.size = [1100, 800];
		win.emit('resize');
		await wait(60);
		assert.deepEqual(saved, [['app.windowSize', { width: 1100, height: 800 }]]);
	});

	it('closed or hidden right after: saved at once, and only then', () => {
		const { win, saved } = setup({ delay: 10000 });
		win.emit('close');
		assert.deepEqual(saved, []);
		win.emit('resize');
		win.emit('close');
		win.emit('hide');
		assert.equal(saved.length, 1);
	});
});
