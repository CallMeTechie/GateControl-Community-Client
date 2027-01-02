/**
 * GateControl -- "Eine Seite geht nicht?" (renderer view under the card DNS-Schutz; the same file in Pro and Community)
 *
 * One blocked page opened for a while (plugin gatecontrol-dns 1.3.0, `status.pages`): what was last blocked on this
 * device, an address typed in, the pages that are open right now, a child's question and the parents' answer. Nothing
 * of it is shown while the server does not offer it (`pages` null) or the core is older.
 *
 * At home without the VPN (plugin 1.4.0, `data.home`) the same card asks for the PC to be assigned first, or says why
 * it does not work there.
 *
 * What may be done is the server's word (`mode`, `can`); this file only draws it. What was last blocked is asked every
 * 10 s while the page is on screen and kept nowhere but here.
 *
 * Data: window.gatecontrol.dnsProtect (core DnsProtectService over IPC); texts: dnsProtect.pages.* of the core locales.
 * Server text only ever goes into textContent / attributes.
 */
(function (root) {
	'use strict';

	const RECENT_MS = 10000;
	const SAY_MS = 8000;

	function el(tag, attrs, kids) {
		const n = document.createElement(tag);
		for (const [k, v] of Object.entries(attrs || {})) {
			if (v === null || v === undefined || v === false) continue;
			if (k === 'text') n.textContent = String(v);
			else if (k === 'class') n.className = v;
			else if (k === 'on') for (const [ev, fn] of Object.entries(v)) n.addEventListener(ev, fn);
			else if (k === 'value') n.value = v;
			else n.setAttribute(k, v === true ? '' : String(v));
		}
		for (const c of kids || []) if (c) n.appendChild(c);
		return n;
	}

	/** Whole minutes left, never less than one while it runs. */
	function leftText(until, now, t) {
		const n = Math.max(1, Math.ceil((until - now) / 60000));
		if (n === 1) return t('dnsProtect.pages.left_one');
		return n < 100 ? t('dnsProtect.pages.left', { n }) : t('dnsProtect.pages.left_h', { h: Math.floor(n / 60), n: n % 60 });
	}

	/**
	 * @param {object} o
	 * @param {HTMLElement} o.host
	 * @param {object} o.api - window.gatecontrol.dnsProtect
	 * @param {Function} o.t
	 * @param {() => string} o.getLocale
	 * @param {object} o.state - window.GCDnsState (onLocalClock)
	 * @param {string} [o.title] - the class of a card's title in this app
	 */
	function mount(o) {
		const { host, api, t, state } = o;
		const T = (k, p) => t(`dnsProtect.pages.${k}`, p);
		const S = { snap: null, recent: null, open: null, typed: {}, longs: {}, peer: null, fresh: false, busy: false, msg: null, shown: true };
		let sayTimer = null;
		let asking = false;

		const pages = () => (S.snap && S.snap.state === 'available' && S.snap.data ? S.snap.data.pages || null : null);
		const home = () => (pages() && S.snap.data.home) || null;
		const H = (k) => t(`dnsProtect.home.${k}`);
		const local = (ms) => state.onLocalClock(ms, S.snap);
		const hm = (ms) => new Intl.DateTimeFormat(o.getLocale() === 'en' ? 'en-GB' : 'de-DE', { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(local(ms)));
		const listName = (id) => (id ? T(`lists.${id}`) : '–');
		const agoText = (s) => { const n = Math.floor(s / 60); return n < 1 ? T('now') : n === 1 ? T('ago_one') : T('ago', { n }); };
		const forText = (c) => (c.for === 'morning' ? T(c.until && new Date(local(c.until)).getDate() === new Date().getDate() ? 'for_today' : 'for_morning') : T(`for_${c.for}`));

		function say(text, type = 'success') {
			S.msg = text ? { text, type } : null;
			clearTimeout(sayTimer);
			if (text) sayTimer = setTimeout(() => { S.msg = null; render(); }, SAY_MS);
		}

		// ── Calls ────────────────────────────────────────

		async function loadRecent() {
			const p = pages();
			if (asking || !p || !p.mode || !p.recent || !S.shown || document.visibilityState !== 'visible') return;
			asking = true;
			const r = await Promise.resolve(api.recentPages()).catch(() => null);
			asking = false;
			S.recent = r && r.ok ? r.entries : null;
			render();
		}

		async function change(op, args, done) {
			if (S.busy) return;
			S.busy = true;
			render();
			const r = await Promise.resolve(api.changePage(op, args)).catch(() => null);
			S.busy = false;
			if (r && r.ok) {
				S.snap = r.snapshot || S.snap;
				S.open = null;
				S.fresh = op === 'allow';
				if (op === 'allow' || op === 'ask') S.typed = {};
				say(r.stronger ? T('stronger') : done);
			} else say((r && r.error) || t('dnsProtect.error.failed'), 'error');
			render();
			loadRecent();
		}

		async function check(key, peerId) {
			const domain = (S.typed[key] || '').trim();
			if (!domain || S.busy) return;
			S.busy = true;
			render();
			const r = await Promise.resolve(api.checkPage(peerId ? { domain, peerId } : { domain })).catch(() => null);
			S.busy = false;
			if (!r || !r.ok) say((r && r.error) || t('dnsProtect.error.failed'), 'error');
			else if (r.page.can === 'wait') say(T('wait'), 'error');
			else if (r.page.can === 'no' && !r.page.danger) say(r.page.alwaysBlocked ? T('always_blocked') : t('dnsProtect.error.failed'), 'error');
			else S.open = { key: `${key}:typed`, typed: true, domain: r.page.domain, peerId, can: r.page.can, for: null, note: r.page.blocked || r.page.danger ? null : T('not_blocked') };
			render();
		}

		async function prove() {
			if (S.busy) return;
			S.busy = true;
			render();
			const r = await Promise.resolve(api.prove()).catch(() => null);
			S.busy = false;
			if (r && r.ok) S.snap = r.snapshot || S.snap;
			else say((r && r.error) || t('dnsProtect.error.failed'), 'error');
			render();
			loadRecent();
		}

		// ── Drawing ──────────────────────────────────────

		const title = (text, chip) => el('div', { class: 'dnsq-head' }, [el('h2', { class: o.title || 'h-card', text }), chip]);
		const desc = (text) => el('p', { class: 'dnsq-desc', text });
		const btn = (act, text, onClick, cls = 'btn-sec', off = false) => el('button', { type: 'button', class: `btn btn-sm ${cls}`, 'data-act': act, disabled: S.busy || off, on: { click: onClick } }, [el('span', { text })]);
		const tag = (text, tone) => el('span', { class: `dnsq-tag t-${tone}`, text });
		const row = (domain, sub, end, attrs = {}) => el('li', { class: 'dnsq-row', ...attrs }, [el('div', { class: 'dnsq-t' }, [el('span', { class: 'mono dnsq-dom', text: domain }), el('span', { class: 'dnsq-desc', text: sub })]), el('div', { class: 'dnsq-end' }, end)]);

		function longSelect(p, current, set, act = 'for') {
			return el('select', { class: 'inp dnsq-sel', 'data-act': act, 'aria-label': T('how_long'), disabled: S.busy, on: { change: (e) => set(e.target.value === 'morning' ? 'morning' : Number(e.target.value)) } },
				p.choices.map((c) => el('option', { value: String(c.for), text: forText(c), selected: c.for === current })));
		}
		/** What was picked for a child's question: it stays while the list is drawn again. */
		const longOf = (p, id) => (p.choices.some((c) => c.for === S.longs[id]) ? S.longs[id] : defaultFor(p));
		const defaultFor = (p) => (p.choices.some((c) => c.for === 60) ? 60 : p.choices[0] && p.choices[0].for);

		/** What opens under a row: how long, the question to the parents, or why not. */
		function detail(p, x) {
			const close = () => { S.open = null; render(); };
			const base = { domain: x.domain, ...(x.peerId ? { peerId: x.peerId } : {}) };
			const keys = { keydown: (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } } };
			if (x.can === 'danger' || x.can === 'no') {
				const go = btn('danger', T('danger_go'), () => change('allow', { ...base, danger: true }), 'btn-sec', !x.known);
				return el('li', { class: 'dnsq-more t-err', role: 'group', 'aria-label': T('danger_title'), on: keys }, [
					el('strong', { text: `${T('danger_title')}: ${x.domain}` }), desc(T('danger_text')), desc(T(x.can === 'danger' ? 'danger_admin' : 'danger_no')),
					x.can === 'danger' ? el('label', { class: 'dnsq-check' }, [el('input', { type: 'checkbox', 'data-act': 'known', checked: x.known, on: { change: (e) => { x.known = e.target.checked; render(); } } }), el('span', { text: T('danger_known') })]) : null,
					el('div', { class: 'dnsq-btns' }, x.can === 'danger' ? [btn('close', T('danger_keep'), close, 'btn-pri'), go] : [btn('close', T('understood'), close, 'btn-pri')]),
				]);
			}
			const ask = x.can === 'ask';
			if (!x.for) x.for = defaultFor(p);
			return el('li', { class: 'dnsq-more', role: 'group', 'aria-label': x.domain, on: keys }, [
				// from the list the page stands right above
				x.typed ? el('span', { class: 'mono dnsq-dom', text: x.domain }) : null,
				x.device ? desc(`${T('device')}: ${x.device}`) : null,
				desc(T('below')),
				x.note ? desc(x.note) : null,
				desc(T(ask ? 'hint_ask' : 'only_device')),
				el('div', { class: 'dnsq-btns' }, [
					ask ? null : longSelect(p, x.for, (v) => { x.for = v; }),
					ask ? btn('go', T('ask_send'), () => change('ask', base, T('sent')), 'btn-pri') : btn('go', T('allow'), () => change('allow', { ...base, for: x.for }), 'btn-pri'),
					btn('close', T('cancel'), close, 'btn-ghost'),
				]),
			]);
		}

		function typed(p, key, peerId, lead) {
			const input = el('input', { class: 'inp mono dnsq-in', type: 'text', 'data-act': `type-${key}`, placeholder: T('enter_only'), 'aria-label': T('enter_only'), autocomplete: 'off', spellcheck: 'false', maxlength: '2000', value: S.typed[key] || '',
				on: { input: (e) => { S.typed[key] = e.target.value; }, keydown: (e) => { if (e.key === 'Enter') check(key, peerId()); } } });
			return [el('div', { class: 'dnsq-btns' }, [lead ? el('span', { class: 'dnsq-desc', text: lead }) : null, input, btn(`check-${key}`, T('check'), () => check(key, peerId()))]),
				S.open && S.open.key === `${key}:typed` ? el('ul', { class: 'dnsq-list' }, [detail(p, S.open)]) : null];
		}

		const runningRow = (g, own) => row(g.domain, (own ? T('row_own', { time: hm(g.until) }) : T('row', { device: g.device, time: hm(g.until) })) + (g.by && !g.byMe ? ` · ${T('by', { name: g.by.name })}` : ''),
			[g.danger ? tag(T('dangerous'), 'err') : null, el('span', { class: 'mono dnsq-left', 'data-until': g.until, text: leftText(local(g.until), Date.now(), t) }), btn(`end-${g.id}`, T('end'), () => change('end', { id: g.id, home: g.home === true }, T('ended')))], { 'data-grant': g.id });

		const card = (id, kids) => el('section', { class: 'card dnsq', 'data-card': id }, kids);

		/** At home without the VPN, and this PC cannot open pages there (yet). */
		function homeCard(h) {
			const box = (head, text) => el('div', { class: 'dnsq-more' }, [el('strong', { text: head }), desc(text)]);
			const kids = [title(T('title'))];
			if (h.state === 'unassigned') kids.push(desc(H('need')), box(H('this_pc'), H('not_yours')), el('div', { class: 'dnsq-btns' }, [btn('request', H('request'), () => change('request', {}, null), 'btn-pri')]), desc(H('vpn')));
			else if (h.state === 'requested') kids.push(box(H('sent_title'), H('sent')), el('div', { class: 'dnsq-btns' }, [btn('withdraw', H('withdraw'), () => change('withdraw', {}, null))]), desc(H('vpn')));
			else if (h.state === 'prove' && !h.problem) kids.push(desc(H('checking')));
			else {
				const why = h.state === 'behind_router' || h.problem === 'behind_router' ? 'router' : h.state === 'gateway_old' ? 'old' : h.state === 'filter_off' ? 'off' : 'unsure';
				kids.push(desc(H('not_now')), box(H(`${why}_title`), H(why)), h.state === 'prove' ? el('div', { class: 'dnsq-btns' }, [btn('prove', H('retry'), prove)]) : null);
			}
			return card('home', kids);
		}

		function cards(p) {
			const out = [];
			for (const a of p.inbox) {
				out.push(card(`ask-${a.id}`, [
					title(T('inbox', { name: a.name }), tag(T('open'), 'warn')),
					el('ul', { class: 'dnsq-list' }, [row(a.domain, T('inbox_row', { time: a.at ? hm(a.at) : '–', device: a.device ? a.device.name : '–' }) + (a.list ? ` · ${T('blocked_by', { list: listName(a.list) })}` : ''), [a.danger ? tag(T('dangerous'), 'err') : null])]),
					a.danger ? el('div', { class: 'dnsq-more t-err' }, [el('strong', { text: T('danger_title') }), desc(T('inbox_danger'))]) : a.can === 'allow' ? null : desc(T(a.can === 'wait' ? 'wait' : 'always_blocked')),
					el('div', { class: 'dnsq-btns' }, [a.can === 'allow' ? longSelect(p, longOf(p, a.id), (v) => { S.longs[a.id] = v; }, `for-${a.id}`) : null, a.can !== 'allow' ? null : btn(`yes-${a.id}`, T('allow'), () => change('answer', { id: a.id, allow: true, for: longOf(p, a.id) }, T('allowed_done')), 'btn-pri'), btn(`no-${a.id}`, T('deny'), () => change('answer', { id: a.id, allow: false }, T('denied_done')))]),
					desc(T('inbox_hint', { name: a.name })),
				]));
			}
			if (p.running.length) {
				out.push(card('running', [title(T('running')), desc(T('running_hint')), el('ul', { class: 'dnsq-list' }, p.running.map((g) => runningRow(g, true))),
					S.fresh ? el('p', { class: 'dnsq-tip', role: 'status' }, [el('strong', { text: `${T('reload_title')}.` }), el('span', { text: ` ${T('reload')}` })]) : null]));
			}
			const h = home();
			if (h && h.state !== 'ready') out.push(homeCard(h));
			else if (p.mode || p.reason === 'profile' || p.reason === 'children') {
				const kids = [title(T('title'))];
				if (!p.mode) kids.push(desc(T(`reasons.${p.reason}`)));
				else {
					if (p.mode === 'ask') kids.push(desc(T('hint_ask')));
					kids.push(desc(T(p.recent ? 'hint' : 'hint_typed')));
					if (p.recent && S.recent) {
						kids.push(S.recent.length ? el('ul', { class: 'dnsq-list' }, S.recent.flatMap((e) => {
							const key = `recent:${e.domain}`;
							const isOpen = !!S.open && S.open.key === key;
							const open = () => { S.open = { key, domain: e.domain, can: e.can }; render(); };
							let end = [];
							if (!e.danger && p.running.some((g) => e.domain === g.domain || e.domain.endsWith(`.${g.domain}`))) end = [tag(T('state_allowed'), 'ok')];
							else if (e.asked === 'open') end = [tag(T('state_open'), 'warn')];
							else if (e.danger) end = [tag(T('dangerous'), 'err'), btn(key, T(e.can === 'danger' ? 'anyway' : 'why'), open)];
							else if (e.can === 'allow' || e.can === 'ask') end = [btn(key, T(e.can), open)];
							return [row(e.domain, `${agoText(e.agoSeconds)} · ${listName(e.list)}`, isOpen ? [] : end, { 'data-recent': e.domain }), isOpen ? detail(p, S.open) : null];
						})) : desc(T('none')));
					}
					kids.push(...typed(p, 'own', () => null, p.recent ? T('not_listed') : null));
				}
				out.push(card('list', kids));
			}
			if (p.asks.length) {
				const tone = { open: 'warn', allowed: 'ok', denied: 'err', expired: 'neutral' };
				out.push(card('asks', [title(T('asks')), el('ul', { class: 'dnsq-list' }, p.asks.slice().reverse().map((a) => row(a.domain, T('asked', { time: a.at ? hm(a.at) : '–' }), [tag(T(`state_${a.state}`), tone[a.state])]))), desc(T('asks_hint'))]));
			}
			const devices = p.children.flatMap((k) => k.devices.map((d) => ({ id: d.peerId, label: `${k.name} · ${d.name}` })));
			if (devices.length) {
				if (!devices.some((d) => d.id === S.peer)) S.peer = devices[0].id;
				// an answer for another device than the one that is chosen now
				if (S.open && S.open.key === 'child:typed' && S.open.peerId !== S.peer) S.open = null;
				if (S.open && S.open.key === 'child:typed') S.open.device = devices.find((d) => d.id === S.peer).label;
				const run = p.children.flatMap((k) => k.running);
				out.push(card('children', [
					title(T('children'), el('select', { class: 'inp dnsq-sel', 'data-act': 'child', 'aria-label': T('device'), disabled: S.busy, on: { change: (e) => { S.peer = Number(e.target.value); if (S.open && S.open.key === 'child:typed') S.open = null; render(); } } }, devices.map((d) => el('option', { value: String(d.id), text: d.label, selected: d.id === S.peer })))),
					desc(T('children_hint')), run.length ? el('ul', { class: 'dnsq-list' }, run.map((g) => runningRow(g, false))) : null, ...typed(p, 'child', () => S.peer, null),
				]));
			}
			return out;
		}

		function render() {
			const p = pages();
			// the focus (and what is being typed) survives the redraw
			const a = host.contains(document.activeElement) ? document.activeElement : null;
			const act = a && a.getAttribute('data-act');
			const sel = a && a.tagName === 'INPUT' && a.type === 'text' ? [a.selectionStart, a.selectionEnd] : null;
			while (host.firstChild) host.removeChild(host.firstChild);
			const list = p ? cards(p) : [];
			host.hidden = !list.length;
			if (!p) { S.recent = null; S.open = null; S.fresh = false; }
			if (S.msg && list.length) list.unshift(el('div', { class: `dnsq-msg t-${S.msg.type === 'error' ? 'err' : 'ok'}`, role: 'status', 'data-msg': S.msg.type, text: S.msg.text }));
			host.append(...list);
			if (act) {
				const again = host.querySelector(`[data-act="${CSS.escape(act)}"]:not(:disabled)`) || (S.open && host.querySelector('.dnsq-more [data-act="go"], .dnsq-more [data-act="close"]'));
				if (again) { again.focus(); if (sel && again.setSelectionRange) again.setSelectionRange(sel[0], sel[1]); }
			}
		}

		function apply(snap) {
			if (!snap || typeof snap !== 'object') return;
			const had = pages();
			S.snap = snap;
			if (S.fresh && pages() && !pages().running.length) S.fresh = false;
			render();
			if (!had || S.recent === null) loadRecent();
		}

		// an older core without these calls: nothing
		if (typeof api.recentPages !== 'function' || typeof api.changePage !== 'function') { host.hidden = true; return { relabel() {}, show() {}, hide() {} }; }
		api.onChange(apply);
		Promise.resolve(api.status()).then(apply).catch(() => {});
		setInterval(loadRecent, RECENT_MS);
		setInterval(() => { for (const n of host.querySelectorAll('[data-until]')) n.textContent = leftText(local(Number(n.getAttribute('data-until'))), Date.now(), t); }, 5000);

		return {
			/** The language changed. */
			relabel: render,
			/** The start page is shown again. */
			show() { S.shown = true; loadRecent(); },
			hide() { S.shown = false; },
		};
	}

	const api = { mount, leftText };
	root.GCDnsPages = api;
	if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
