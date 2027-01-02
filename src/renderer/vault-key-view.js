/**
 * GateControl – a new key of a vault: the bar above its content and the three dialogs (Vault, Drive's vault folders,
 * Tresor notebooks).
 *
 *   question()  a key this PC cannot place: who made it? "Schlüssel übernehmen" only after the box was ticked;
 *               "Niemand war es" is remembered, the bar stays red. check.kind 'earlier': a key from before (a backup was put
 *               in on the server?); 'personal': the key of the person's own vault is not remembered here any more.
 *   members()   a key change of a shared vault: the safety numbers of the members not compared on this PC yet.
 *   lost()      a vault the server does not list any more: to read, into a new vault, or its copy here goes (own question).
 *   account()   the server does not know this Vault account: set up again from the copy, or the copy goes.
 *   devices()   "Neuen Schlüssel erzeugen" in Drive / Notizen: the devices not confirmed on this PC yet, and the
 *               recovery key (typed once, or a new one).
 *
 * No box is ever ticked beforehand. Texts: vaultKey.*, vaultLost.*, vaultAccount.*; styles: styles/vault.css. Names only via textContent.
 */
(function (root, factory) {
	const api = factory();
	if (typeof module === 'object' && module.exports) module.exports = api;
	else root.GCVaultKeyView = api;
}(typeof self !== 'undefined' ? self : this, () => {
	'use strict';

	const SVG = 'http://www.w3.org/2000/svg';
	const ICONS = {
		key: 'M4 15a4 4 0 1 0 8 0a4 4 0 1 0-8 0|M11 12l9-9|M16 7l3 3',
		alert: 'M12 3 2 20h20L12 3z|M12 10v4|M12 17h.01',
		shield: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z',
		device: 'M9 2h6a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z|M11 18h2',
		close: 'M18 6 6 18|M6 6l12 12',
	};

	/** What the bar of a vault says → { kind: 'denied' | 'key' | 'members', text, button } or null. */
	function bar(v, name, t) {
		if (!v || !v.check) return null;
		if (v.check === 'members') return { kind: 'members', text: t('vaultKey.bar.members', { name }), button: t('vaultKey.bar.compare') };
		const earlier = v.checkKind === 'earlier';
		return v.denied
			? { kind: 'denied', text: t(earlier ? 'vaultKey.bar.earlierDenied' : 'vaultKey.bar.denied', { name }), button: t('vaultKey.bar.show') }
			: { kind: 'key', text: t(earlier ? 'vaultKey.bar.earlier' : v.checkKind === 'personal' ? 'vaultKey.bar.personal' : 'vaultKey.bar.key', { name }), button: t('vaultKey.bar.check') };
	}

	/** "Erzeugen" works once every device was compared and the recovery key is typed (its shape) or a new one picked. */
	function devicesReady(check, ticked, { text = '', fresh = false } = {}) {
		const list = (check && check.devices) || [];
		if (!list.every((d) => ticked.has(d.deviceId))) return false;
		return !(check && check.recovery) || fresh || String(text).replace(/[\s-]/g, '').length === 56;
	}

	/**
	 * @param {object} o
	 * @param {Function} o.t
	 * @param {HTMLElement} o.host - where the dialogs go
	 * @param {(res) => string} o.errorText
	 * @param {Function} [o.open] - the page's own dialog: ({ title, sub, body, actions: [{ id, label, cls, run }] }) → { close, buttons }
	 */
	function create(o) {
		const { t } = o;
		let nid = 0;

		function el(tag, attrs, kids) {
			const n = document.createElement(tag);
			for (const [k, v] of Object.entries(attrs || {})) {
				if (v === null || v === undefined || v === false) continue;
				if (k === 'text') n.textContent = v;
				else if (k === 'click') n.addEventListener('click', v);
				else n.setAttribute(k, v === true ? '' : String(v));
			}
			for (const c of kids || []) if (c) n.appendChild(c);
			return n;
		}
		function icon(name) {
			const s = document.createElementNS(SVG, 'svg');
			for (const [k, v] of Object.entries({ width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, v);
			for (const d of ICONS[name].split('|')) { const p = document.createElementNS(SVG, 'path'); p.setAttribute('d', d); s.appendChild(p); }
			return s;
		}
		const button = (label, cls, run, id) => el('button', { type: 'button', class: `btn ${cls}`, 'data-act': id, text: label, click: run });
		const number = (n) => el('div', { class: 'vt-safety', 'aria-label': n }, String(n || '—').split(/\s+/).map((g) => el('span', { text: g })));
		/** A box to tick — never ticked beforehand. */
		function tick(label, onChange) {
			const input = el('input', { type: 'checkbox', id: `vk-c${++nid}` });
			input.addEventListener('change', () => onChange(input.checked));
			return el('label', { class: 'vt-check', for: input.id }, [input, el('span', { text: label })]);
		}

		let shown = null;
		function close() {
			if (!shown) return;
			const d = shown;
			shown = null;
			document.removeEventListener('keydown', d.key, true);
			d.scrim.remove();
			if (d.before && d.before.isConnected) d.before.focus();
		}
		function openOwn({ title, sub, body, actions }) {
			close();
			const buttons = {};
			const id = `vk-t${++nid}`;
			const x = el('button', { type: 'button', class: 'btn btn-ghost btn-icon vt-ib', title: t('vaultKey.close'), 'aria-label': t('vaultKey.close'), click: close }, [icon('close')]);
			const box = el('div', { class: 'card vt-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': id, tabindex: '-1' }, [
				el('div', { class: 'vt-dialog-head' }, [el('div', null, [el('h2', { class: 'disp', id, text: title }), el('span', { class: 'vt-desc', text: sub })]), x]),
				...body,
				el('div', { class: 'vt-dlg-actions' }, actions.map((a) => { const b = button(a.label, a.cls, a.run, a.id); buttons[a.id] = b; return b; })),
			]);
			const scrim = el('div', { class: 'vt-scrim vk-scrim' }, [box]);
			scrim.addEventListener('pointerdown', (e) => { if (e.target === scrim) close(); });
			const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
			document.addEventListener('keydown', key, true);
			shown = { scrim, key, before: document.activeElement };
			o.host.appendChild(scrim);
			box.focus();
			return { close, buttons };
		}
		const open = o.open || openOwn;

		/** The bar above the vault's content → an element, or null (nothing to ask). */
		function barEl(v, name, run) {
			const b = bar(v, name, t);
			if (!b) return null;
			return el('div', { class: `vt-banner ${b.kind === 'denied' ? 'vt-banner-err' : 'vt-banner-warn'} vk-bar`, role: b.kind === 'denied' ? 'alert' : 'status', 'data-check': b.kind }, [
				icon(b.kind === 'denied' ? 'alert' : 'key'), el('span', { text: b.text }), button(b.button, 'btn-ghost btn-sm', run, 'vault-key-check'),
			]);
		}

		/** Runs fn() with every button off; a failed answer is shown in `err` → the answer. */
		async function send(d, err, paint, fn, text) {
			if (d.busy) return null; // (Enter once more)
			d.busy = true;
			err.textContent = '';
			for (const b of Object.values(d.buttons)) b.disabled = true;
			let r;
			try { r = await fn(); } catch (e) { r = { ok: false, code: (e && e.code) || 'failed' }; }
			d.busy = false;
			for (const b of Object.values(d.buttons)) b.disabled = false;
			paint();
			if ((!r || !r.ok) && !(r && r.code === 'cancelled')) err.textContent = (text && text(r)) || o.errorText(r || { ok: false, code: 'failed' });
			return r;
		}

		/**
		 * check: the answer of keyCheck ({ kind, entries, code, denied }); waits: changes wait on this PC (Vault), else nothing new can be
		 * saved (Drive, Notizen); confirm({ code, deny }) → { ok }; done(denied).
		 */
		function question({ name, check, waits = false, confirm, done }) {
			const of = check.kind === 'earlier' || check.kind === 'personal' ? check.kind : 'question';
			// the own vault: the app tried this key on every entry here — none there: another question; it opens some: their titles to look
			// at; it opens none: not to be accepted
			const n = check.entries || { total: 0, opens: 0 };
			const own = of !== 'personal' ? '' : !n.total ? 'empty' : !n.opens ? 'wrong' : n.opens < n.total ? 'part' : 'ask';
			const wrong = own === 'wrong';
			let sure = false;
			const err = el('div', { class: 'vt-err', role: 'alert' });
			const answer = async (deny) => {
				if (!deny && !sure) return;
				const r = await send(d, err, paint, () => confirm({ code: check.code, deny, ...(own ? { entries: n.seen } : {}) }), (x) => (x && x.code === 'safety' ? t(own ? 'vaultKey.personal.changed' : 'vaultKey.question.changed') : ''));
				if (r && r.ok) { d.close(); if (done) done(deny); }
			};
			const d = open({
				title: t(`vaultKey.${of}.title`, { name }),
				sub: t(`vaultKey.${of}.${of === 'earlier' && !waits ? 'subFiles' : 'sub'}`),
				body: [
					el('div', { class: `vt-note ${wrong || own === 'part' ? 'vt-note-warn' : 'vt-note-neutral'}` }, [el('b', { text: t(own ? `vaultKey.personal.${own}Title` : `vaultKey.${of}.askTitle`, n) }), el('span', { text: own === 'part' ? plural('vaultKey.personal.partText', n.total - n.opens) : t(own ? `vaultKey.personal.${own}Text` : waits ? 'vaultKey.question.askText' : 'vaultKey.question.askTextFiles') })]),
					own === 'part' ? el('ul', { class: 'vk-titles', tabindex: '0' }, (n.titles || []).map((x) => el('li', { text: x || '—' }))) : null,
					of === 'earlier' ? el('span', { class: 'vt-hint', text: t(waits ? 'vaultKey.earlier.after' : 'vaultKey.earlier.afterFiles') }) : null,
					wrong ? null : tick(t(own === 'empty' || own === 'part' ? `vaultKey.personal.${own}Sure` : `vaultKey.${of}.sure`), (on) => { sure = on; paint(); }),
					err,
				].filter(Boolean),
				actions: [
					...(check.denied || of === 'personal' ? [] : [{ id: 'deny', label: t('vaultKey.question.nobody'), cls: 'btn-danger vk-left', run: () => answer(true) }]),
					{ id: 'later', label: t('vaultKey.later'), cls: 'btn-ghost', run: () => d.close() },
					...(wrong ? [] : [{ id: 'ok', label: t('vaultKey.question.ok'), cls: 'btn-pri', run: () => answer(false) }]),
				],
			});
			const paint = () => { if (d.buttons.ok) d.buttons.ok.disabled = !sure; };
			paint();
			return d;
		}

		/** members: [{ userId, name, safetyNumber, changed: compared before, and it was another one }]; confirm(members) → { ok }. */
		function members({ name, members: list, confirm, done }) {
			const ticked = new Set();
			const err = el('div', { class: 'vt-err', role: 'alert' });
			const all = () => list.every((m) => ticked.has(m.userId));
			const d = open({
				title: t('vaultKey.members.title', { name }),
				sub: t('vaultKey.members.sub'),
				body: [
					...list.map((m) => el('div', { class: 'vt-safety-box', 'data-user': m.userId }, [
						el('div', null, [icon('shield'), el('span', { text: t('vaultKey.members.numberOf', { name: m.name }) })]),
						m.changed ? el('div', { class: 'vt-err', text: t('vaultKey.members.changed', { name: m.name }) }) : null,
						number(m.safetyNumber),
						tick(t('vaultKey.members.same', { name: m.name }), (on) => { if (on) ticked.add(m.userId); else ticked.delete(m.userId); paint(); }),
					])),
					el('span', { class: 'vt-hint', text: t('vaultKey.members.hint') }),
					err,
				],
				actions: [
					{ id: 'later', label: t('vaultKey.later'), cls: 'btn-ghost', run: () => d.close() },
					{ id: 'ok', label: t('vaultKey.members.ok'), cls: 'btn-pri', run: async () => {
						if (!all()) return;
						const r = await send(d, err, paint, () => confirm(list.map((m) => ({ userId: m.userId, safetyNumber: m.safetyNumber }))));
						if (r && r.ok) { d.close(); if (done) done(); }
					} },
				],
			});
			const paint = () => { d.buttons.ok.disabled = !all(); };
			paint();
			return d;
		}

		/**
		 * check: { devices: [{ deviceId, name, platform, safetyNumber }], recovery }; recover(text) → { ok } makes the typed
		 * recovery key known; notes: a notebook; rotate({ devices, newRecovery }) → { ok, recoveryKey? } | { code: 'vault_devices_check', check }.
		 */
		function devices({ name, check, notes = false, recover, rotate, done }) {
			const ticked = new Set();
			const st = { text: '', fresh: false };
			const hidden = (x) => notes && x.platform === 'android';
			const wait = check.devices.some(hidden);
			const err = el('div', { class: 'vt-err', role: 'alert' });
			const input = el('input', { class: 'inp vk-rk', id: `vk-r${++nid}`, type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: '7KQ2-M9ZD-…' });
			input.addEventListener('input', () => { st.text = input.value; paint(); });
			const hint = el('span', { class: 'vt-hint' });
			const swap = el('button', { type: 'button', class: 'vk-link', 'data-act': 'fresh', click: () => { st.fresh = !st.fresh; paint(); if (!st.fresh) input.focus(); } });
			const field = check.recovery ? el('div', { class: 'field' }, [el('label', { for: input.id, text: t('vaultKey.devices.recovery') }), input, el('div', { class: 'vk-hint' }, [hint, swap])]) : null;
			const d = open({
				title: t('vaultKey.devices.title'),
				sub: check.devices.length ? t(notes ? 'vaultKey.devices.subNotes' : 'vaultKey.devices.sub', { name }) : t(notes ? 'vaultKey.devices.subNotesNone' : 'vaultKey.devices.subNone', { name }),
				body: [
					...check.devices.map((x) => el('div', { class: 'vt-safety-box', 'data-device': x.deviceId }, [
						el('div', null, [icon('device'), el('span', { text: x.name || t('vaultKey.devices.unnamed') })]),
						number(x.safetyNumber),
						// where the other device shows its own number; a phone does not show it for notes yet: nothing to tick there
						el('span', { class: 'vt-hint', text: t(`vaultKey.devices.where.${!notes ? 'drive' : hidden(x) ? 'androidNotYet' : x.platform === 'windows' ? 'windows' : 'web'}`) }),
						hidden(x) ? null : tick(t('vaultKey.devices.same'), (on) => { if (on) ticked.add(x.deviceId); else ticked.delete(x.deviceId); paint(); }),
					])),
					wait ? null : field,
					err,
				].filter(Boolean),
				actions: [
					{ id: 'later', label: t(wait ? 'vaultKey.later' : 'vaultKey.cancel'), cls: wait ? 'btn-pri' : 'btn-ghost', run: () => d.close() },
					...(wait ? [] : [{ id: 'ok', label: t('vaultKey.devices.ok'), cls: 'btn-pri', run: async () => {
						if (!devicesReady(check, ticked, st)) return;
						const r = await send(d, err, paint, async () => {
							if (check.recovery && !st.fresh) {
								const k = await recover(st.text);
								if (!k || !k.ok) return k;
							}
							return rotate({ devices: check.devices.map((x) => ({ deviceId: x.deviceId, safetyNumber: x.safetyNumber })), newRecovery: !!check.recovery && st.fresh });
						});
						if (r && r.ok) { d.close(); done(r); return; }
						// another device came in between: asked again, nothing ticked
						if (r && r.code === 'vault_devices_check' && r.check) { d.close(); devices({ name, check: r.check, notes, recover, rotate, done }); }
					} }]),
				],
			});
			const paint = () => {
				input.hidden = st.fresh;
				hint.textContent = t(st.fresh ? 'vaultKey.devices.freshHint' : 'vaultKey.devices.recoveryHint');
				swap.textContent = t(st.fresh ? 'vaultKey.devices.keep' : 'vaultKey.devices.fresh');
				if (d.buttons.ok) d.buttons.ok.disabled = !devicesReady(check, ticked, st);
			};
			paint();
			return d;
		}

		// ── A vault the server does not list any more ─────────

		const plural = (key, n, p = {}) => t(`${key}.${n === 1 ? 'one' : 'other'}`, { ...p, count: n });

		/** v.lost: { ended, unsent, taking } → the bar with "Ansehen" / "Fortsetzen". */
		function lostBar(v, name, run) {
			const kind = v.lost.taking ? 'taking' : v.lost.ended ? 'ended' : 'missing';
			return el('div', { class: 'vt-banner vt-banner-warn vk-bar', role: 'status', 'data-lost': kind }, [
				icon('alert'), el('span', { text: t(`vaultLost.bar.${kind}`, { name }) }), button(t(v.lost.taking ? 'vaultLost.bar.go' : 'vaultLost.bar.show'), 'btn-ghost btn-sm', run, 'vault-lost-show'),
			]);
		}

		/** count: entries here; take() → { ok }, remove() → { ok } (only after its own question). */
		function lost({ name, count, lost: l, take, remove, done }) {
			const err = el('div', { class: 'vt-err', role: 'alert' });
			const k = l.ended ? 'vaultLost.ended' : 'vaultLost.missing';
			const text = [t(`${k}.text`), !l.ended && l.unsent ? plural('vaultLost.missing.unsent', l.unsent) : ''].filter(Boolean).join(' ');
			const d = open({
				title: t(`${k}.title`, { name }),
				sub: t(`${k}.sub`),
				body: [
					el('div', { class: 'vt-note vt-note-neutral' }, [el('b', { text: plural(`${k}.count`, l.ended ? l.unsent : count) }), el('span', { text })]),
					el('div', { class: 'vt-note vt-note-neutral' }, [el('b', { text: t('vaultLost.missing.takeTitle') }), el('span', { text: t(`${k}.takeText`) })]),
					err,
				],
				actions: [
					{ id: 'remove', label: t('vaultLost.remove'), cls: 'btn-danger vk-left', run: () => { d.close(); removeDialog({ title: t('vaultLost.confirm.title', { name }), sub: plural('vaultLost.confirm.sub', count), sure: t('vaultLost.confirm.sure'), remove, done }); } },
					{ id: 'later', label: t('vaultLost.later'), cls: 'btn-ghost', run: () => d.close() },
					{ id: 'ok', label: t('vaultLost.take'), cls: 'btn-pri', run: async () => {
						const r = await send(d, err, () => {}, take);
						if (r && r.ok) { d.close(); if (done) done('taken'); }
					} },
				],
			});
			return d;
		}

		/** A copy here goes: asked once more, the box never ticked beforehand. */
		function removeDialog({ title, sub, sure: label, gone = null, remove, done }) {
			let sure = false;
			const err = el('div', { class: 'vt-err', role: 'alert' });
			const d = open({
				title,
				gone,
				sub,
				body: [tick(label, (on) => { sure = on; paint(); }), err],
				actions: [
					{ id: 'later', label: t('vaultLost.cancel'), cls: 'btn-ghost', run: () => d.close() },
					{ id: 'ok', label: t('vaultLost.remove'), cls: 'btn-danger', run: async () => {
						if (!sure) return;
						const r = await send(d, err, paint, remove);
						if (r && r.ok) { d.close(); if (done) done('removed'); }
					} },
				],
			});
			const paint = () => { d.buttons.ok.disabled = !sure; };
			paint();
			return d;
		}

		// ── The server does not know this account ─────────────

		/** gone: 'none' | 'other' (vault status().gone). */
		function accountBar(gone, run) {
			return el('div', { class: 'vt-banner vt-banner-warn vk-bar', role: 'status', 'data-gone': gone }, [
				icon('alert'), el('span', { text: t(`vaultAccount.bar.${gone}`) }), button(t('vaultAccount.bar.show'), 'btn-ghost btn-sm', run, 'vault-gone-show'),
			]);
		}

		/** The entries as an encrypted file: save(password) → { ok, count }; then() opens what was there before. */
		function exportDialog({ gone = null, save, done, then }) {
			const err = el('div', { class: 'vt-err', role: 'alert' });
			const input = el('input', { class: 'inp', type: 'password', id: `vk-p${++nid}`, autocomplete: 'off' });
			const go = async () => {
				if (!input.value) return;
				const r = await send(d, err, paint, () => save(input.value));
				if (r && r.ok) { input.value = ''; d.close(); if (done) done(plural('vaultExport.done', r.count)); if (then) then(); }
			};
			input.addEventListener('input', () => { err.textContent = ''; paint(); });
			input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
			const d = open({
				gone,
				title: t('vaultExport.title'),
				sub: t('vaultExport.text'),
				body: [el('div', { class: 'field' }, [el('label', { for: input.id, text: t('vaultExport.password') }), input]), err],
				actions: [
					{ id: 'later', label: t('vaultLost.cancel'), cls: 'btn-ghost', run: () => { d.close(); if (then) then(); } },
					{ id: 'ok', label: t('vaultExport.go'), cls: 'btn-pri', run: go },
				],
			});
			const paint = () => { d.buttons.ok.disabled = !input.value; };
			paint();
			return d;
		}

		/** restore(password) → { ok } (gone 'none'), save(password) (the encrypted file), remove() → { ok } (only after its own question). */
		function account(a) {
			const { gone, count, restore, save, remove, done } = a;
			const err = el('div', { class: 'vt-err', role: 'alert' });
			const input = el('input', { class: 'inp', type: 'password', id: `vk-p${++nid}`, autocomplete: 'off' });
			input.addEventListener('input', () => { err.textContent = ''; paint(); });
			input.addEventListener('keydown', (e) => { if (e.key === 'Enter') again(); });
			const again = async () => {
				if (gone !== 'none' || !input.value) return;
				const r = await send(d, err, paint, () => restore(input.value));
				if (r && r.ok) { input.value = ''; d.close(); if (done) done('restored'); }
			};
			const d = open({
				gone, // (the page closes it when the server's answer about the account changes)
				title: t(`vaultAccount.${gone}.title`),
				sub: t(`vaultAccount.${gone}.sub`),
				body: [
					el('div', { class: 'vt-note vt-note-neutral' }, [el('b', { text: plural('vaultAccount.count', count) }), el('span', { text: t('vaultAccount.text') })]),
					el('div', { class: 'vt-note vt-note-neutral' }, [el('b', { text: t(`vaultAccount.${gone}.takeTitle`) }), el('span', { text: t(`vaultAccount.${gone}.takeText`) })]),
					...(gone === 'none' ? [el('div', { class: 'field' }, [el('label', { for: input.id, text: t('vaultAccount.password') }), input])] : []),
					err,
				],
				actions: [
					{ id: 'remove', label: t('vaultLost.remove'), cls: 'btn-danger vk-left', run: () => { d.close(); removeDialog({ title: t('vaultAccount.confirm.title'), sub: plural('vaultAccount.confirm.sub', count), sure: t('vaultAccount.confirm.sure'), gone, remove, done }); } },
					{ id: 'later', label: t('vaultLost.later'), cls: 'btn-ghost', run: () => d.close() },
					...(gone === 'other' ? [{ id: 'save', label: t('vaultExport.button'), cls: 'btn-pri', run: () => { d.close(); exportDialog({ gone, save, done: (x) => { if (done) done('saved', x); }, then: () => account(a) }); } }] : []),
					...(gone === 'none' ? [{ id: 'ok', label: t('vaultAccount.restore'), cls: 'btn-pri', run: again }] : []),
				],
			});
			const paint = () => { if (d.buttons.ok) d.buttons.ok.disabled = !input.value; };
			paint();
			return d;
		}

		return { bar: barEl, question, members, devices, lostBar, lost, accountBar, account, close };
	}

	return { bar, devicesReady, create };
}));
