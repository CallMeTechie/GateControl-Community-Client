/**
 * GateControl -- names of files that come from others, as the pages show them (renderer, no DOM access)
 *
 * A name can hold characters nobody sees, or ones that turn the writing direction and so show another ending. The page
 * shows each of them as „�“; the core leaves them out when it saves a file (utils/foreign-file.js visibleName — the
 * same set, compared in test/visible-name.test.js). Loaded as a plain script before the pages (window.GCVisibleName).
 */
(function (root, factory) {
	const api = factory();
	if (typeof module === 'object' && module.exports) module.exports = api;
	else root.GCVisibleName = api;
})(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	// the flags of England, Scotland, Wales (a black flag and tags) stay; so do the joiners Persian, Hindi and emoji need
	const HIDDEN_RE = /(\u{1f3f4}[\u{e0030}-\u{e0039}\u{e0061}-\u{e007a}]{2,6}\u{e007f})|[\u0080-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0\ufff9-\ufffb\u{e0000}-\u{e007f}\p{Cs}]/gu;

	/** For showing only; anything but a string stays as it is. */
	const visible = (name) => (typeof name === 'string' ? name.replace(HIDDEN_RE, (_, flag) => flag || '\ufffd') : name);

	return { visible };
});
