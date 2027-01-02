/**
 * GateControl -- Vault view state (renderer, no DOM access)
 *
 * Pure helpers for the page "Vault" (plugin gatecontrol-vault, the end-to-end
 * encrypted password manager) and its quick search window (Strg+Alt+P):
 * the fields of the seven entry types (API keys: presets, expiry, formats
 * recognised in main), the read-only view of a later version's types, list
 * filters and sections, the quick
 * search ranking and its keys, letter avatars, header / footer texts, the
 * edit draft (entry JSON v1 ↔ form), strength, error texts, emergency access
 * texts, roles, the import summary and where a push message leads. Loaded as
 * a plain script before vault-view.js / vault-quick.js (window.GCVaultState)
 * and required by the node tests (test/vault-state.test.js).
 *
 * Inputs are what window.gatecontrol.vault returns (core VaultService: lists
 * carry titles, user names and metadata — no secrets); `t` is the i18n
 * function (keys vault.* of the app locales). The same file is used by Pro
 * and Community.
 */
(function (root, factory) {
	const api = factory();
	if (typeof module !== 'undefined' && module.exports) module.exports = api;
	else root.GCVaultState = api;
})(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	const TYPES = ['login', 'totp', 'note', 'card', 'wifi', 'identity', 'apikey'];
	const PRESETS = ['generic', 'github-token', 'github-actions', 'aws', 'oauth', 'ssh'];
	const ENVIRONMENTS = ['production', 'staging', 'test', 'development'];
	const REMIND = [0, 7, 14, 30];
	const REMIND_DEFAULT = 14;
	const EXPIRY_QUICK = [['d30', 30], ['d90', 90], ['y1', 365], ['never', 0]];
	const ROLES = ['read', 'write', 'manage'];
	const AUTO_LOCK = [0, 1, 5, 15, 60];
	const WAIT_CHOICES = [24, 48, 168, 336, 720];
	const APP_ROUTE = 'plg-gatecontrol-vault';
	const TOPIC_PREFIX = 'plugin:gatecontrol-vault:';
	const PUSH_TOPICS = ['share', 'emergency'];
	const PUSH_EVENTS = ['shared', 'requested', 'denied', 'granted', 'released'];
	const ID_RE = /^[A-Za-z0-9_-]{16,40}$/;
	const EMERGENCY_ID_RE = /^[0-9a-f]{24}$/;
	const MIN_MASTER = 12;
	const MAX_IMPORT_BYTES = 20 * 1024 * 1024;

	/**
	 * Fields per type, in the order of the detail page and the edit form
	 * (entry JSON v1, core utils/vault.js normalizeEntry). secret: masked,
	 * revealed only on request; multiline: a text area.
	 */
	const FIELDS = {
		login: [{ key: 'username' }, { key: 'password', secret: true }, { key: 'totp', secret: true, totp: true }],
		totp: [{ key: 'totp', secret: true, totp: true }],
		note: [],
		card: [{ key: 'holder' }, { key: 'number', secret: true }, { key: 'expiry' }, { key: 'cvc', secret: true }, { key: 'pin', secret: true }],
		wifi: [{ key: 'ssid' }, { key: 'password', secret: true }, { key: 'security' }, { key: 'hidden', check: true }],
		identity: [{ key: 'name' }, { key: 'email' }, { key: 'phone' }, { key: 'address', multiline: true }, { key: 'birthday' }],
		// API key: `preset` and `remind` are not rows (the template, the reminder days of `expires`)
		apikey: [
			{ key: 'service' }, { key: 'environment', env: true }, { key: 'keyId', mono: true }, { key: 'secret', secret: true, multiline: true },
			{ key: 'envName', mono: true }, { key: 'scopes', chips: true }, { key: 'expires', date: true, expiry: true },
			{ key: 'created', date: true }, { key: 'rotated', date: true },
		],
	};

	const str = (v) => (v === null || v === undefined ? '' : String(v));
	const pad = (n) => String(n).padStart(2, '0');
	const localeTag = (locale) => (locale === 'en' ? 'en-GB' : 'de-DE');
	const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

	/** t() of a counted text: `${key}.one` / `${key}.other` with {{ count }} (and the params of `extra`). */
	function plural(t, key, n, extra) {
		const count = Number(n) || 0;
		return t(`${key}.${count === 1 ? 'one' : 'other'}`, { ...(extra || {}), count });
	}

	// ── Avatars ──────────────────────────────────────────────

	/** First letter or digit of a title, upper case ('#' without one). */
	function letter(title) {
		const m = /[\p{L}\p{N}]/u.exec(str(title));
		return m ? m[0].toLocaleUpperCase('de-DE') : '#';
	}

	/** Java's String.hashCode (the Android app picks the same tone). */
	function hashCode(s) {
		let h = 0;
		for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
		return h;
	}

	/** One of five tones (0 blue, 1 red, 2 green, 3 amber, 4 violet) by title. */
	function tone(title) {
		const h = hashCode(str(title).toLowerCase());
		return ((h % 5) + 5) % 5;
	}

	// ── Times ────────────────────────────────────────────────

	const msOf = (v) => {
		if (Number.isFinite(v)) return v;
		const ms = Date.parse(str(v));
		return Number.isFinite(ms) ? ms : null;
	};
	const dayKey = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

	/** '07:42' */
	function clockOf(ms) {
		const d = new Date(ms);
		return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
	}

	/** ISO / ms → 'heute 07:42' / 'gestern 18:03' / '20.10.2026'. '' when unknown. */
	function when(v, t, locale, now = Date.now()) {
		const ms = msOf(v);
		if (ms === null) return '';
		const d = new Date(ms);
		const today = new Date(now);
		const yesterday = new Date(now);
		yesterday.setDate(yesterday.getDate() - 1);
		if (dayKey(d) === dayKey(today)) return t('vault.time.today', { time: clockOf(ms) });
		if (dayKey(d) === dayKey(yesterday)) return t('vault.time.yesterday', { time: clockOf(ms) });
		return d.toLocaleDateString(localeTag(locale), { day: '2-digit', month: '2-digit', year: 'numeric' });
	}

	/** Seconds → '4:12'. */
	function minSec(totalSeconds) {
		const s = Math.max(0, Math.ceil(Number(totalSeconds) || 0));
		return `${Math.floor(s / 60)}:${pad(s % 60)}`;
	}

	// ── Header, footer ───────────────────────────────────────

	/** '214 Einträge · 3 Tresore · abgeglichen 07:42' (+ offline / pending). */
	function headerText(t, { entries = 0, vaults = 0, status = null } = {}, locale = 'de', now = Date.now()) {
		const parts = [plural(t, 'vault.head.entries', entries), plural(t, 'vault.head.vaults', vaults)];
		const st = status || {};
		const sync = st.sync || {};
		if (sync.state === 'running') parts.push(t('vault.head.syncing'));
		else if (sync.state === 'offline') parts.push(t('vault.head.offline'));
		else if (sync.state === 'error') parts.push(t('vault.head.syncError'));
		else if (Number.isFinite(st.lastSyncAt)) {
			const ms = st.lastSyncAt;
			const sameDay = dayKey(new Date(ms)) === dayKey(new Date(now));
			parts.push(t('vault.head.synced', { time: sameDay ? clockOf(ms) : when(ms, t, locale, now) }));
		}
		if (st.pending > 0) parts.push(plural(t, 'vault.head.pending', st.pending));
		return parts.join(' · ');
	}

	/**
	 * Footer: 'Vault entsperrt · sperrt in 4:12 min' while unlocked (auto-lock
	 * after the last activity), else 'Vault gesperrt'.
	 */
	function lockText(t, status, lastActivity, now = Date.now()) {
		const st = status || {};
		if (!st.unlocked) return t('vault.foot.locked');
		const m = Number(st.autoLockMinutes);
		if (m === 0) return t('vault.foot.unlockedHidden');
		if (!(m > 0) || !Number.isFinite(lastActivity)) return t('vault.foot.unlocked');
		const left = (m * 60000 - (now - lastActivity)) / 1000;
		return t('vault.foot.unlockedIn', { time: minSec(left) });
	}

	// ── Lists ────────────────────────────────────────────────

	/** Vault names by id ('…' while a name cannot be read). */
	function vaultNames(vaults, t) {
		const out = new Map();
		for (const v of vaults || []) out.set(v.id, v.name || (v.personal && t ? t('vault.vaults.personal') : '…'));
		return out;
	}

	/** Second line of a list row: 'admin · nas.gc.internal' (never a secret). */
	function rowSub(e) {
		const parts = [];
		const sub = str(e && e.subtitle);
		if (sub) parts.push(sub);
		const host = str(e && e.host);
		if (host && host !== sub) parts.push(host);
		return parts.join(' · ');
	}

	/** A type this version shows and edits (else a later version's entry: read-only, every field masked). */
	const isKnown = (type) => TYPES.includes(type);

	/** Label of an API key's environment ('' when none / unknown). */
	const envLabel = (t, env) => (ENVIRONMENTS.includes(env) ? t(`vault.apikey.env.${env}`) : '');

	/**
	 * Second line of a list row with the type in view: an API key 'AWS · Produktion · AKIA…WXYZ', a later version's
	 * entry 'Unbekannte Art – nur lesen', else rowSub().
	 */
	function entrySub(e, t) {
		if (!e) return '';
		if (e.known === false || (e.type && !isKnown(e.type))) return t('vault.unknown.row');
		if (e.type === 'apikey') return [str(e.service), envLabel(t, e.environment), str(e.keyIdHint)].filter(Boolean).join(' · ') || str(e.envName);
		return rowSub(e);
	}

	const fold = (s) => str(s).toLocaleLowerCase('de-DE').normalize('NFD').replace(/[̀-ͯ]/g, '');

	/** Does a summary match the search text (every word in title, sub, user name, host or a web address)? */
	function matches(e, query) {
		const words = fold(query).split(/\s+/).filter(Boolean);
		if (!words.length) return true;
		const hay = fold([e.title, e.subtitle, e.username, e.host, e.service, e.envName, ...(Array.isArray(e.urls) ? e.urls : []), ...(Array.isArray(e.tags) ? e.tags : [])].join('\n'));
		return words.every((w) => hay.includes(w));
	}

	/**
	 * The list of the page: one vault (or all), the search text and (1.7.0) one tag or „Ohne Tag“ — all AND.
	 * tag: a tag in any spelling; untagged: the entries without one.
	 */
	function filterEntries(entries, { vaultId = null, query = '', tag = null, untagged = false } = {}) {
		const f = { tag, untagged };
		return (entries || []).filter((e) => (!vaultId || e.vaultId === vaultId) && matches(e, query) && tagMatch(e, f));
	}

	/** Sections: favourites first (when there are some, no search and no tag chosen), then all A–Z. */
	function sections(entries, { query = '', tag = null, untagged = false } = {}) {
		const list = entries || [];
		const favs = list.filter((e) => e.fav);
		if (!favs.length || str(query).trim() || tagFilterOn({ tag, untagged })) return [{ key: 'all', items: list }];
		return [{ key: 'favorites', items: favs }, { key: 'all', items: list }];
	}

	// ── Tags (plugin gatecontrol-vault 1.7.0) ────────────────
	// The same rules as core utils/vault.js (cleanTag … retagPlan), the portal and Android; the shared cases are
	// @gatecontrol/client-core test/fixtures/tag-vectors.json. `tags`: a top-level array of strings on the entry,
	// missing when there are none (never []); no hierarchy ("Privat/Familie" is one tag), no colours, no list of its
	// own. Renaming / removing across vaults runs in main (core VaultService.retag).

	const MAX_TAGS = 20;
	const MAX_TAG_CHARS = 40;
	const TAG_BLANK_RE = /[\u0000-\u001f\u007f,]/g;
	const isString = (x) => typeof x === 'string';
	const tagText = (v) => (typeof v === 'string' ? v : '');

	/** One tag as every client writes it ('' when nothing is left). */
	function cleanTag(raw) {
		if (typeof raw !== 'string') return '';
		const s = raw.normalize('NFC').replace(TAG_BLANK_RE, ' ').replace(/\s+/g, ' ').trim().replace(/^#+ ?/, '').trim();
		return Array.from(s).slice(0, MAX_TAG_CHARS).join('').trim();
	}

	/** The key two tags are the same by ("Bank" = "bank"; "Büro" ≠ "Buro"). */
	const tagKey = (s) => tagText(s).toLocaleLowerCase('de');

	/** The stored order (and the order shown): German collation, base letters; equal ones by code units. */
	function compareTags(a, b) {
		const x = tagText(a);
		const y = tagText(b);
		const c = x.localeCompare(y, 'de', { sensitivity: 'base' });
		if (c) return c;
		if (x < y) return -1;
		return x > y ? 1 : 0;
	}

	/** A list → the tags to store: cleaned, without doubles (the first spelling), at most 20, sorted. */
	function normalizeTags(list) {
		const out = [];
		const seen = new Set();
		const src = Array.isArray(list) ? list : [];
		for (let i = 0; i < src.length && out.length < MAX_TAGS; i++) {
			const s = cleanTag(src[i]);
			const k = tagKey(s);
			if (s && !seen.has(k)) {
				seen.add(k);
				out.push(s);
			}
		}
		return out.sort(compareTags);
	}

	/** Can this version change an entry's tags? (none, or an array of strings; anything else is a later format) */
	const tagsEditable = (d) => !d || d.tags === undefined || (Array.isArray(d.tags) && d.tags.every(isString));
	/** The tags to show: the strings of `tags` (also of a later format). */
	const entryTags = (d) => (d && Array.isArray(d.tags) ? d.tags.filter((s) => isString(s) && s !== '') : []);
	const hasTagKey = (tags, key) => (Array.isArray(tags) ? tags : []).some((s) => tagKey(cleanTag(s)) === key);

	/**
	 * The tags of list summaries (their `tags`, `vaultId`) → [{ tag, key, count, vaults: { vaultId: n } }] in the stored
	 * order. The name is the spelling most entries use (the first one seen on a tie).
	 */
	function tagIndex(summaries) {
		const byKey = new Map();
		for (const e of Array.isArray(summaries) ? summaries : []) {
			const seen = new Set();
			for (const raw of e && Array.isArray(e.tags) ? e.tags : []) {
				const s = cleanTag(raw);
				const k = tagKey(s);
				if (!s || seen.has(k)) continue;
				seen.add(k);
				let it = byKey.get(k);
				if (!it) {
					it = { tag: s, key: k, count: 0, vaults: new Map(), spell: new Map() };
					byKey.set(k, it);
				}
				it.count++;
				const vid = e.vaultId == null ? '' : String(e.vaultId);
				it.vaults.set(vid, (it.vaults.get(vid) || 0) + 1);
				it.spell.set(s, (it.spell.get(s) || 0) + 1);
			}
		}
		return [...byKey.values()].map((it) => {
			let best = it.tag;
			for (const [s, n] of it.spell) if (n > it.spell.get(best)) best = s;
			return { tag: best, key: it.key, count: it.count, vaults: Object.fromEntries(it.vaults) };
		}).sort((a, b) => compareTags(a.tag, b.tag));
	}

	/** The n tags with the most entries (the filter's chips beyond 8), shown in the stored order. */
	function topTags(index, n) {
		return (Array.isArray(index) ? index : []).slice().sort((a, b) => b.count - a.count || compareTags(a.tag, b.tag)).slice(0, n)
			.sort((a, b) => compareTags(a.tag, b.tag));
	}

	/** The spelling a typed tag takes: an existing tag's ("bank" → "Bank"), else the cleaned text. */
	function canonicalTag(index, typed) {
		const s = cleanTag(typed);
		const k = tagKey(s);
		const hit = s ? (Array.isArray(index) ? index : []).find((it) => it.key === k) : null;
		return hit ? hit.tag : s;
	}

	/**
	 * The name „Umbenennen“ sends (main takes it as given): another existing tag's spelling (a merge, „bank“ → „Bank“),
	 * the typed spelling when it is the same tag written differently („bank“ → „Bank“ of `from` itself), '' when empty.
	 */
	function retagTarget(index, from, typed) {
		const s = cleanTag(typed);
		if (!s) return '';
		if (tagKey(s) === tagKey(cleanTag(from))) return s;
		return canonicalTag(index, s);
	}

	const vaultCount = (it, vid) => (vid && Object.prototype.hasOwnProperty.call(it.vaults, vid) ? it.vaults[vid] : 0);

	/**
	 * Suggestions below the tag field → { items: [{ tag, count, here, vaults }], create }. Typed text: the tags that
	 * start with it, then those that contain it — first the target vault's (count there, here: true), then the other
	 * vaults' (count and vaults: { vaultId: n }); create: the new tag („Neuer Tag „…““) unless it exists. An empty field:
	 * the 6 most used tags of the target vault. Tags the entry has are left out. o: { vaultId, taken: [tag], limit = 8 }
	 */
	function tagSuggestions(index, typed, o = {}) {
		const x = o || {};
		const vid = x.vaultId || null;
		const all = Array.isArray(index) ? index : [];
		const taken = new Set((Array.isArray(x.taken) ? x.taken : []).map((s) => tagKey(cleanTag(s))));
		const q = cleanTag(typed);
		const k = tagKey(q);
		const free = all.filter((it) => !taken.has(it.key));
		const inVault = (it) => vaultCount(it, vid) > 0;
		const asHere = (it) => ({ tag: it.tag, count: vaultCount(it, vid), here: true, vaults: null });
		if (!q) {
			return { items: free.filter(inVault).sort((a, b) => vaultCount(b, vid) - vaultCount(a, vid) || compareTags(a.tag, b.tag)).slice(0, 6).map(asHere), create: null };
		}
		const rank = (a, b) => (a.key.startsWith(k) ? 0 : 1) - (b.key.startsWith(k) ? 0 : 1) || compareTags(a.tag, b.tag);
		const hits = free.filter((it) => it.key.includes(k));
		const here = hits.filter(inVault).sort(rank).map(asHere);
		const other = hits.filter((it) => !inVault(it)).sort(rank).map((it) => ({ tag: it.tag, count: it.count, here: false, vaults: it.vaults }));
		const exists = taken.has(k) || all.some((it) => it.key === k);
		return { items: [...here, ...other].slice(0, x.limit || 8), create: exists ? null : q };
	}

	/** A tag added to an entry's list (the editor's order kept) → { tags, added, reason: null | 'empty' | 'double' | 'full' }. */
	function addTag(list, raw) {
		const tags = Array.isArray(list) ? list.slice() : [];
		const s = cleanTag(raw);
		if (!s) return { tags, added: false, reason: 'empty' };
		if (hasTagKey(tags, tagKey(s))) return { tags, added: false, reason: 'double' };
		if (tags.length >= MAX_TAGS) return { tags, added: false, reason: 'full' };
		tags.push(s);
		return { tags, added: true, reason: null };
	}

	/** Is a tag filter on? ({ tag } with something left after cleaning, or { untagged: true }) */
	const tagFilterOn = (f) => !!(f && (f.untagged === true || cleanTag(f.tag)));

	/** Does a summary pass the tag filter ({ tag: a tag (any spelling) } or { untagged: true }; neither: all)? AND with the rest. */
	function tagMatch(e, f) {
		const tags = e && Array.isArray(e.tags) ? e.tags : [];
		if (f && f.untagged === true) return !tags.length;
		const key = f && f.tag ? tagKey(cleanTag(f.tag)) : '';
		return !key || hasTagKey(tags, key);
	}

	/**
	 * The chip bar under the vault chips: the tags of what the vault / special filter / search leave (`base`) with their
	 * counts (0 hidden, except the chosen one); more than 8 → the 8 most used (+ the chosen one) and „Alle Tags …“;
	 * „Ohne Tag“ while some entry has none (or it is chosen). null: no bar — no entry of `stock` has a tag and none is
	 * chosen. → { chips: [{ tag, key, count, on }], all: index of base, more, none, noneOn }
	 */
	function tagBar(stock, base, f) {
		const sel = f && !f.untagged && cleanTag(f.tag) ? tagKey(cleanTag(f.tag)) : null;
		const noneOn = !!(f && f.untagged === true);
		const all = tagIndex(stock);
		if (!all.length && !sel && !noneOn) return null;
		const index = tagIndex(base);
		let shown = index.length > 8 ? topTags(index, 8) : index;
		if (sel && !shown.some((it) => it.key === sel)) {
			// the chosen tag stays (with 0 here), in the spelling the entries use
			const known = index.find((it) => it.key === sel) || all.find((it) => it.key === sel);
			const hit = known && known.count && index.includes(known) ? known : { tag: known ? known.tag : cleanTag(f.tag), key: sel, count: 0, vaults: {} };
			shown = shown.concat([hit]).sort((a, b) => compareTags(a.tag, b.tag));
		}
		const none = (base || []).filter((e) => !(Array.isArray(e.tags) && e.tags.length)).length;
		return {
			chips: shown.map((it) => ({ tag: it.tag, key: it.key, count: it.count, on: it.key === sel })),
			all: index,
			more: index.length > 8,
			none: none || noneOn ? none : null,
			noneOn,
		};
	}

	/** A list row's tags: up to two and „+n“ (the chosen tag marked) → { shown: [{ tag, hit }], more, title }. */
	function rowTags(tags, f) {
		const list = (Array.isArray(tags) ? tags : []).filter((s) => isString(s) && s !== '');
		const sel = f && !f.untagged && cleanTag(f.tag) ? tagKey(cleanTag(f.tag)) : null;
		return {
			shown: list.slice(0, 2).map((s) => ({ tag: s, hit: !!sel && tagKey(cleanTag(s)) === sel })),
			more: Math.max(0, list.length - 2),
			title: list.join(', '),
		};
	}

	/** Where a tag is („Persönlich 3 · Eltern 1 (nur lesen)“), the vaults in the order of the page. */
	function tagWhere(t, counts, vaults) {
		const list = vaults || [];
		const nm = vaultNames(list, t);
		const order = list.map((v) => v.id);
		const pos = (id) => { const i = order.indexOf(id); return i < 0 ? order.length : i; };
		return Object.keys(counts || {}).sort((a, b) => pos(a) - pos(b)).map((vid) => {
			const v = list.find((x) => x.id === vid);
			return `${nm.get(vid) || '…'} ${counts[vid]}${v && !v.canWrite ? ` ${t('vault.tags.readOnlySuffix')}` : ''}`;
		}).join(' · ');
	}

	/** The people a vault is shared with (besides oneself): 0 for a personal vault. */
	const sharedWith = (v) => (v && !v.personal && Array.isArray(v.members) ? Math.max(0, v.members.length - 1) : 0);

	/**
	 * The dialog's text from vault.retag(…, { dryRun: true }) ({ count, byVault, kept, locked, merge }) →
	 * { main, more: [lines], merge } — „Ändert 1 Eintrag in „Haushalt“ (geteilt mit 2 Personen).“, the read-only vaults
	 * that keep the tag, entries of a later version, the history note.
	 */
	function retagInfo(t, res, { rename = true, tag = '', target = '', vaults = [] } = {}) {
		const r = res || {};
		const nm = vaultNames(vaults, t);
		const name = (vid) => nm.get(vid) || '…';
		const n = Number(r.count) || 0;
		const byVault = isObj(r.byVault) ? r.byVault : {};
		// in the order of the page (personal first)
		const order = vaults.map((v) => v.id);
		const pos = (id) => { const i = order.indexOf(id); return i < 0 ? order.length : i; };
		const vids = Object.keys(byVault).sort((a, b) => pos(a) - pos(b));
		const inKey = rename ? 'vault.tags.changeIn' : 'vault.tags.dropIn';
		const nKey = rename ? 'vault.tags.changeN' : 'vault.tags.dropN';
		const people = (vid) => sharedWith(vaults.find((v) => v.id === vid));
		let main;
		if (!n) main = t('vault.tags.nothing');
		else if (vids.length === 1) {
			const p = people(vids[0]);
			main = `${plural(t, inKey, n, { vault: name(vids[0]) })}${p ? ` (${plural(t, 'vault.tags.sharedWith', p)})` : ''}.`;
		} else {
			main = `${plural(t, nKey, n)}: ${vids.map((vid) => {
				const p = people(vid);
				return `${t('vault.tags.vaultCount', { vault: name(vid), count: byVault[vid] })}${p ? ` (${plural(t, 'vault.tags.sharedWith', p)})` : ''}`;
			}).join(' · ')}.`;
		}
		const more = [];
		if (!rename && n) more.push(t('vault.tags.dropKeep'));
		const kept = isObj(r.kept) ? r.kept : {};
		for (const vid of Object.keys(kept)) more.push(plural(t, 'vault.tags.keptRo', kept[vid], { vault: name(vid), tag }));
		if (Number(r.locked) > 0) more.push(plural(t, 'vault.tags.keptLocked', Number(r.locked), { tag }));
		if (n) more.push(t('vault.tags.historyNote'));
		return { main, more, merge: rename ? (r.merge ? t('vault.tags.mergeNow', { tag: target }) : t('vault.tags.mergeHint')) : null };
	}

	/** The toast after „Umbenennen“ / „Entfernen“ ({ saved, queued, failed }) → { text, error }. */
	function retagDone(t, res, rename) {
		const r = res || {};
		const saved = Number(r.saved) || 0;
		const queued = Number(r.queued) || 0;
		const failed = Number(r.failed) || 0;
		const parts = [plural(t, rename ? 'vault.tags.renamed' : 'vault.tags.removed', saved + queued)];
		if (queued) parts.push(plural(t, 'vault.tags.queued', queued));
		if (failed) parts.push(plural(t, 'vault.tags.failed', failed));
		return { text: parts.join(' '), error: failed > 0 };
	}

	/** „Keine Einträge mit Tag „Bank“ in „Haushalt“.“ / „Keine Einträge ohne Tag.“ — scope: the vault's name or null. */
	function tagEmptyText(t, f, scope) {
		if (f && f.untagged === true) return scope ? t('vault.tags.emptyNoneIn', { vault: scope }) : t('vault.tags.emptyNone');
		const tag = cleanTag(f && f.tag);
		return scope ? t('vault.tags.emptyTagIn', { tag, vault: scope }) : t('vault.tags.emptyTag', { tag });
	}

	/** The import preview's switch: „Ordner / Gruppen / Sammlungen als Tags übernehmen“ (tagsFrom of the parse answer). */
	function importTagKey(tagsFrom) {
		const kinds = (Array.isArray(tagsFrom) ? tagsFrom : []).filter((k) => ['folders', 'collections', 'groups', 'tags'].includes(k));
		if (!kinds.length) return null;
		return `vault.import.take.${kinds.length > 1 ? 'mixed' : kinds[0]}`;
	}

	/** Filter chips: 'Alle · 214', then each vault with its count. */
	function filterChips(vaults, t) {
		const list = vaults || [];
		const total = list.reduce((n, v) => n + (Number(v.count) || 0), 0);
		const names = vaultNames(list, t);
		return [{ id: null, label: t('vault.filter.count', { name: t('vault.filter.all'), count: total }) }]
			.concat(list.map((v) => ({ id: v.id, label: t('vault.filter.count', { name: names.get(v.id), count: Number(v.count) || 0 }) })));
	}

	// ── Order by web address („Passt zu“) ────────────────────
	// The same rules as core utils/vault.js (exactHost, siteOf, hostFit): the exact host before only the domain.

	const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'ac', 'edu', 'or', 'ne', 'go']);

	/** "https://WWW.Nas.Example.test.:5001/x" → "www.nas.example.test" (no case, port, trailing dot; "www." stays); null when no host. */
	function exactHost(url) {
		if (typeof url !== 'string') return null;
		let s = url.trim().toLowerCase();
		if (!s) return null;
		const i = s.indexOf('://');
		if (i >= 0) s = s.slice(i + 3);
		s = s.split('/')[0].split('?')[0].split('#')[0];
		s = s.slice(s.lastIndexOf('@') + 1).split(':')[0].replace(/\.+$/, '');
		if (!s || !/^[\p{L}\p{Nd}.-]+$/u.test(s)) return null;
		return s;
	}

	/** The registrable domain of a host ("www." left out): "nas.example.test" → "example.test"; an IP stays. */
	function siteOf(host) {
		const h = host.startsWith('www.') ? host.slice(4) : host;
		if (/^[\d.]+$/.test(h)) return h;
		const parts = h.split('.').filter(Boolean);
		if (parts.length <= 2) return parts.join('.');
		const n = parts[parts.length - 1].length === 2 && SECOND_LEVEL.has(parts[parts.length - 2]) ? 3 : 2;
		return parts.slice(-n).join('.');
	}

	/** How an entry's web addresses (`urls`) fit a page: 'host' (exactly its host), 'domain' (only its domain) or null. */
	function hostFit(urls, webAddress) {
		const page = exactHost(webAddress);
		if (!page) return null;
		const want = siteOf(page);
		let fit = null;
		for (const u of Array.isArray(urls) ? urls : []) {
			const x = exactHost(u);
			if (!x) continue;
			if (x === page) return 'host';
			if (siteOf(x) === want) fit = 'domain';
		}
		return fit;
	}

	/** 0 exact host, 1 only the domain, 2 neither — the first key when suggesting by web address. */
	const fitRank = (urls, webAddress) => ({ host: 0, domain: 1 }[hostFit(urls, webAddress)] ?? 2);

	/** Is the search text a web address ("nas.example.test", "https://nas.example.test/login")? */
	const looksLikeAddress = (query) => !/\s/.test(str(query).trim()) && str(query).includes('.') && !!exactHost(query);

	// ── Quick search (Strg+Alt+P) ────────────────────────────

	/**
	 * Ranked hits: title starts with › a word of the title starts with › title contains › elsewhere; favourites first within.
	 * When the search text is a web address, entries with exactly its host come first, then those with only its domain
	 * (the ranking above within each group).
	 */
	function quickSearch(entries, query, limit = 8) {
		const q = fold(query).trim();
		if (!q) return [];
		const address = looksLikeAddress(query) ? str(query).trim() : null;
		const scored = [];
		for (const e of entries || []) {
			if (e.trashed || !matches(e, q)) continue;
			const title = fold(e.title);
			let score = 3;
			if (title.startsWith(q)) score = 0;
			else if (title.split(/[\s\-_.()/]+/).some((w) => w.startsWith(q))) score = 1;
			else if (title.includes(q)) score = 2;
			scored.push({ e, fit: address ? fitRank(e.urls, address) : 0, score: score * 2 + (e.fav ? 0 : 1) });
		}
		scored.sort((a, b) => a.fit - b.fit || a.score - b.score || str(a.e.title).localeCompare(str(b.e.title), 'de', { sensitivity: 'base' }));
		return scored.slice(0, limit).map((x) => x.e);
	}

	/**
	 * A key in the quick search → its action: 'down', 'up', 'close', 'password'
	 * (Enter), 'username' (Strg+B), 'totp' (Strg+T), 'url' (Strg+O), else null.
	 * k: { key, ctrlKey, altKey, shiftKey, metaKey, isComposing }
	 */
	function quickKey(k) {
		if (!k || k.isComposing) return null;
		const key = str(k.key);
		const mod = !!(k.ctrlKey || k.metaKey);
		if (k.altKey) return null;
		if (!mod && !k.shiftKey) {
			if (key === 'ArrowDown') return 'down';
			if (key === 'ArrowUp') return 'up';
			if (key === 'Escape') return 'close';
			if (key === 'Enter') return 'password';
			return null;
		}
		if (mod && !k.shiftKey) {
			const c = key.toLowerCase();
			if (c === 'b') return 'username';
			if (c === 't') return 'totp';
			if (c === 'o') return 'url';
			if (c === 'n' || key === 'ArrowDown') return 'down';
			if (c === 'p' || key === 'ArrowUp') return 'up';
		}
		if (k.shiftKey && !mod && key === 'Tab') return 'up';
		return null;
	}

	/**
	 * What an action does with a hit: { kind: 'copy', field } | { kind: 'open', url }
	 * | null (the hit has nothing for it). Enter copies the password (an API
	 * key's secret), a 2FA-only entry its code, otherwise the user name.
	 */
	function quickCommand(action, hit) {
		if (!hit) return null;
		const url = Array.isArray(hit.urls) ? hit.urls.map(openableUrl).find(Boolean) : null;
		switch (action) {
			case 'password':
				if (hit.hasPassword) return { kind: 'copy', field: 'password' };
				if (hit.type === 'apikey' && hit.hasSecret) return { kind: 'copy', field: 'secret' };
				if (hit.hasTotp) return { kind: 'copy', field: 'totp' };
				if (hit.username) return { kind: 'copy', field: 'username' };
				return null;
			case 'username': return hit.username ? { kind: 'copy', field: 'username' } : null;
			case 'totp': return hit.hasTotp ? { kind: 'copy', field: 'totp' } : null;
			case 'url': return url ? { kind: 'open', url } : null;
			default: return null;
		}
	}

	/** Selection after 'up' / 'down' (wraps around). */
	function moveSelection(index, action, count) {
		if (!(count > 0)) return 0;
		const i = Number.isInteger(index) ? index : 0;
		if (action === 'down') return (i + 1) % count;
		if (action === 'up') return (i - 1 + count) % count;
		return Math.min(Math.max(i, 0), count - 1);
	}

	/** '482913' → '482 913' (8 digits: 4 + 4). */
	function prettyCode(code) {
		const c = str(code);
		if (c.length === 6) return `${c.slice(0, 3)} ${c.slice(3)}`;
		if (c.length === 8) return `${c.slice(0, 4)} ${c.slice(4)}`;
		return c;
	}

	// ── Detail ───────────────────────────────────────────────

	/** Label key of a field. */
	const fieldLabel = (key) => `vault.field.${key}`;

	/**
	 * Rows of the detail page from an entry ({ type, data }) → [{ key, label,
	 * secret, totp, multiline, copy (field name for vault:copy), hasValue }].
	 * Values are not part of the rows: the view reads plain ones from the
	 * entry and shows secret ones only when revealed.
	 */
	function detailRows(entry) {
		const data = (entry && entry.data) || {};
		const fields = isObj(data.fields) ? data.fields : {};
		// a later version's type: every field masked, its own key as the label (rawLabel), nothing lost
		if (!isKnown(data.type)) {
			return Object.keys(fields).sort().filter((k) => str(fields[k])).map((k) => ({ key: k, label: k, rawLabel: true, secret: true, multiline: true, copy: k }));
		}
		const type = data.type;
		const preset = presetOf(data);
		const rows = [];
		for (const f of FIELDS[type]) {
			if (!str(fields[f.key])) continue;
			if (f.check) { if (fieldOn(fields[f.key])) rows.push({ key: f.key, label: fieldLabel(f.key), check: true }); continue; }
			if (type === 'apikey') {
				const copy = f.env || f.chips || f.date ? null : f.key;
				rows.push({ key: f.key, label: apikeyLabel(f.key, preset), secret: !!f.secret, multiline: !!f.multiline, mono: !!f.mono, env: !!f.env, chips: !!f.chips, date: !!f.date, expiry: !!f.expiry, copy });
				continue;
			}
			rows.push({ key: f.key, label: fieldLabel(f.key), secret: !!f.secret, totp: !!f.totp, multiline: !!f.multiline, copy: f.key });
		}
		// identity: e-mail as user name of the type 'login' is not repeated
		return rows;
	}

	/** A check field (the Wi-Fi's `hidden`) is on: true / 1 / ja / yes (the rule of core utils/vault.js wifiOf). */
	const fieldOn = (v) => /^(true|1|ja|yes)$/i.test(str(v).trim());

	/** Masked text of a secret: dots, at most 14. */
	const mask = (value) => '•'.repeat(Math.min(Math.max(str(value).length, 8), 14));

	/** A card number shown masked: '•••• 1234'. */
	function maskedNumber(value) {
		const n = str(value).replace(/\D/g, '');
		return n.length >= 4 ? `•••• ${n.slice(-4)}` : mask(value);
	}

	/** 'Persönlich · geändert gestern 18:03 auf „Büro-PC“'. */
	function changedText(t, summary, vaultName, locale, now = Date.now()) {
		const w = when(summary && summary.updatedAt, t, locale, now);
		const vault = str(vaultName);
		if (!w) return vault;
		if (summary.device) return t('vault.changed', { vault, when: w, device: summary.device });
		return t('vault.changedShort', { vault, when: w });
	}

	// ── Edit draft ───────────────────────────────────────────

	/**
	 * A new entry's draft. An API key: opts.preset (the template), opts.today (ISO day → „Erstellt am“), opts.custom
	 * (the template's suggested extra fields, presetCustom()).
	 */
	function emptyDraft(type, vaultId, opts = {}) {
		const tp = TYPES.includes(type) ? type : 'login';
		const d = { id: null, vaultId: vaultId || null, type: tp, title: '', fav: false, notes: '', urls: tp === 'login' ? [''] : [], apps: [], fields: {}, custom: [], tags: [], extra: {} };
		if (tp === 'apikey') {
			d.fields = { preset: PRESETS.includes(opts.preset) ? opts.preset : 'generic', remind: String(REMIND_DEFAULT) };
			if (isoDay(opts.today)) d.fields.created = isoDay(opts.today);
			d.custom = Array.isArray(opts.custom) ? opts.custom.map((c) => ({ ...c })) : [];
		}
		return d;
	}

	const KNOWN = new Set(['v', 'type', 'title', 'fav', 'notes', 'urls', 'apps', 'fields', 'custom', 'match', 'tags']);

	/** „Passt zu“ in the form: 'exact' (only this very address) or 'domain' (the default; also any value of a later version). */
	const matchChoice = (draft) => (draft && draft.match === 'exact' ? 'exact' : 'domain');

	/** The detail shows „Passt zu: Nur genau dieser Adresse“: only for 'exact' with a web address (the default shows nothing). */
	const matchShown = (data) => !!(data && data.match === 'exact' && Array.isArray(data.urls) && data.urls.some((u) => str(u).trim()));

	/** The form's choice → draft: 'exact' is kept, the domain removes the key. */
	function setMatch(draft, choice) {
		if (choice === 'exact') draft.match = 'exact';
		else delete draft.match;
		return draft;
	}

	/**
	 * An entry ({ id, vaultId, data }) → draft (unknown keys kept in `extra`; `match` as it is, also a value of a later
	 * version). `tags`: the list to edit (normalised); tags of a later format stay as they are in `tagsRaw` (shown, not
	 * edited).
	 */
	function draftFrom(entry) {
		const d = (entry && entry.data) || {};
		const extra = {};
		for (const [k, v] of Object.entries(d)) if (!KNOWN.has(k)) extra[k] = v;
		// a later version's type stays (draftError refuses it: such an entry is never saved here)
		const type = TYPES.includes(d.type) ? d.type : str(d.type) || 'login';
		const urls = Array.isArray(d.urls) ? d.urls.map(str) : [];
		const out = {
			id: entry && entry.id ? entry.id : null,
			vaultId: entry && entry.vaultId ? entry.vaultId : null,
			type,
			title: str(d.title),
			fav: d.fav === true,
			notes: str(d.notes),
			urls: type === 'login' && !urls.length ? [''] : urls,
			apps: Array.isArray(d.apps) ? d.apps.map(str) : [],
			fields: isObj(d.fields) ? Object.fromEntries(Object.entries(d.fields).map(([k, v]) => [k, str(v)])) : {},
			custom: Array.isArray(d.custom) ? d.custom.filter(isObj).map((c) => ({ name: str(c.name), value: str(c.value), secret: c.secret === true })) : [],
			tags: tagsEditable(d) ? normalizeTags(d.tags) : [],
			extra,
		};
		if (!tagsEditable(d)) out.tagsRaw = JSON.parse(JSON.stringify(d.tags === undefined ? null : d.tags));
		if (d.match !== undefined && d.match !== 'domain') out.match = d.match;
		return out;
	}

	/**
	 * Draft → entry JSON v1 for vault:save. Fields of other types stay (a
	 * changed type keeps what it had), empty values and empty custom rows go.
	 * `match`: 'exact' is written, the domain (default) is left out, a value of
	 * a later version stays unchanged. `tags`: normalised, no key when there are
	 * none (never []); a later format (`tagsRaw`) is written back as it was.
	 */
	function draftToData(draft) {
		const d = draft || emptyDraft('login');
		const fields = {};
		for (const [k, v] of Object.entries(d.fields || {})) {
			const val = str(v);
			if (val.trim() !== '') fields[k] = k === 'totp' ? val.trim() : val;
		}
		const out = { ...(d.extra || {}), v: 1, type: d.type, title: str(d.title).trim() };
		if (d.fav) out.fav = true;
		if (str(d.notes).trim()) out.notes = str(d.notes);
		out.urls = (d.urls || []).map((u) => str(u).trim()).filter(Boolean);
		out.apps = (d.apps || []).map((u) => str(u).trim()).filter(Boolean);
		out.fields = fields;
		// a template's suggested field (tpl) left empty is not kept
		out.custom = (d.custom || []).filter((c) => !(c.tpl && str(c.value) === ''))
			.map((c) => ({ name: str(c.name).trim(), value: str(c.value), secret: c.secret === true }))
			.filter((c) => c.name !== '' || c.value !== '');
		if (d.match !== undefined && d.match !== null && d.match !== 'domain') out.match = d.match;
		if (d.tagsRaw !== undefined) out.tags = JSON.parse(JSON.stringify(d.tagsRaw));
		else {
			const tags = normalizeTags(d.tags);
			if (tags.length) out.tags = tags;
		}
		return out;
	}

	/** null when the draft can be saved, else the i18n key of what is missing. */
	function draftError(draft) {
		if (!draft || !TYPES.includes(draft.type)) return 'vault.err.invalid';
		if (!str(draft.title).trim()) return 'vault.edit.titleRequired';
		if (!draft.vaultId) return 'vault.err.invalid';
		return null;
	}

	/** Did the person change anything (discard question)? */
	function draftChanged(a, b) {
		return JSON.stringify(draftToData(a)) !== JSON.stringify(draftToData(b)) || str(a && a.vaultId) !== str(b && b.vaultId);
	}

	/** Web address with a scheme for "Öffnen" (https:// added to a bare host), or null. */
	function openableUrl(url) {
		const u = str(url).trim();
		if (!u || /\s/.test(u)) return null;
		if (/^https?:\/\//i.test(u)) return u;
		// a scheme (javascript:, file:, mailto: …) is not opened; 'nas.local:5000' is a host with a port
		if (/^[a-z][a-z0-9+.-]*:(?!\d+(\/|$))/i.test(u)) return null;
		return /^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(u) ? `https://${u}` : null;
	}

	// ── API keys ─────────────────────────────────────────────
	// The same rules as core utils/vault.js (isoDay, expiryInfo, envText, remindDays).

	const PRESET_LABELS = {
		'github-token': { secret: 'token' },
		'github-actions': { secret: 'value', envName: 'secretName' },
		aws: { secret: 'awsSecret', keyId: 'awsKeyId' },
		oauth: { secret: 'clientSecret', keyId: 'clientId' },
		ssh: { secret: 'privateKey', keyId: 'publicKey' },
	};
	// extra fields a template suggests (custom, left out when empty)
	const PRESET_CUSTOM = {
		'github-actions': [{ key: 'repo', secret: false }],
		aws: [{ key: 'region', secret: false }],
		oauth: [{ key: 'redirect', secret: false }],
		ssh: [{ key: 'passphrase', secret: true }],
	};

	/** The template of an API key ('generic' when none / unknown). */
	const presetOf = (data) => {
		const p = data && isObj(data.fields) ? str(data.fields.preset) : '';
		return PRESETS.includes(p) ? p : 'generic';
	};

	/** Label key of an API key's field: the template's name ("Access Key ID", "Token") or the plain one. */
	function apikeyLabel(key, preset) {
		const own = PRESET_LABELS[preset] && PRESET_LABELS[preset][key];
		return own ? `vault.apikey.f.${own}` : fieldLabel(key);
	}

	/** The template's suggested extra fields for a new API key: [{ name, value: '', secret, tpl: true }]. */
	function presetCustom(preset, t) {
		return (PRESET_CUSTOM[preset] || []).map((c) => ({ name: t(`vault.apikey.custom.${c.key}`), value: '', secret: c.secret, tpl: true }));
	}

	/** Another template for a draft: its labels; a new entry's empty suggested fields are swapped for the new ones. */
	function applyPreset(draft, preset, t) {
		const p = PRESETS.includes(preset) ? preset : 'generic';
		draft.fields.preset = p;
		if (!draft.id) draft.custom = draft.custom.filter((c) => !(c.tpl && str(c.value) === '')).concat(presetCustom(p, t));
		return draft;
	}

	/**
	 * What main recognised in a pasted value ({ preset, service, kind, environment? }) → the draft: an empty
	 * „Dienst“, the template while still „Allgemein“, an empty environment. → the keys it filled.
	 */
	function applyDetection(draft, match, t) {
		const filled = [];
		if (!match || !draft || draft.type !== 'apikey') return filled;
		const f = draft.fields;
		if (match.service && !str(f.service).trim()) { f.service = match.service; filled.push('service'); }
		if (match.preset && match.preset !== 'generic' && presetOf(draft) === 'generic') { applyPreset(draft, match.preset, t); filled.push('preset'); }
		if (match.environment && ENVIRONMENTS.includes(match.environment) && !str(f.environment)) { f.environment = match.environment; filled.push('environment'); }
		return filled;
	}

	/** The hint below the secret field for a recognised format (null: nothing to say). */
	function detectHint(t, match, filled) {
		if (!match || !match.kind) return null;
		if (/^aws-(temp-)?key-id$/.test(match.kind)) return { cls: 'is-warn', text: t('vault.apikey.awsIdHint') };
		const what = t(`vault.apikey.kind.${match.kind}`);
		return { cls: 'is-good', text: t((filled || []).includes('service') ? 'vault.apikey.detected' : 'vault.apikey.detectedPlain', { what }) };
	}

	const pad2 = (n) => String(n).padStart(2, '0');

	/** "2027-03-05" / "05.03.2027" → "2027-03-05" (a real day), else ''. */
	function isoDay(text) {
		const s = str(text).trim();
		let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
		let y; let mo; let d;
		if (m) [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
		else if ((m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s))) [y, mo, d] = [Number(m[3]), Number(m[2]), Number(m[1])];
		else return '';
		const x = new Date(Date.UTC(y, mo - 1, d));
		if (x.getUTCFullYear() !== y || x.getUTCMonth() !== mo - 1 || x.getUTCDate() !== d) return '';
		return `${y}-${pad2(mo)}-${pad2(d)}`;
	}

	/** The device's day as ISO. */
	function today(now = Date.now()) {
		const x = new Date(now);
		return `${x.getFullYear()}-${pad2(x.getMonth() + 1)}-${pad2(x.getDate())}`;
	}

	/** ISO day + n days. */
	function addDays(iso, n) {
		const day = isoDay(iso);
		if (!day) return '';
		const [y, m, d] = day.split('-').map(Number);
		const x = new Date(Date.UTC(y, m - 1, d + n));
		return `${x.getUTCFullYear()}-${pad2(x.getUTCMonth() + 1)}-${pad2(x.getUTCDate())}`;
	}

	const dayNo = (iso) => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d) / 86400000; };

	/** ISO day → '14.12.2026' / '14/12/2026'. */
	function dayText(iso, locale) {
		const d = isoDay(iso);
		if (!d) return '';
		const [y, m, dd] = d.split('-').map(Number);
		return new Date(y, m - 1, dd).toLocaleDateString(localeTag(locale), { day: '2-digit', month: '2-digit', year: 'numeric' });
	}

	/** `remind` → days (missing / unreadable: 14; "0": off). */
	const remindDays = (v) => (/^\d{1,3}$/.test(str(v).trim()) ? Math.min(365, Number(str(v).trim())) : REMIND_DEFAULT);

	/**
	 * The expiry of an API key (a summary with `expires` / `remind`, or an entry's data) on the device's day →
	 * null or { expires, days, remind, state: 'expired' | 'soon' | 'ok' }.
	 */
	function expiryOf(x, now = Date.now()) {
		if (!x || x.type !== 'apikey') return null;
		const f = isObj(x.fields) ? x.fields : null;
		const expires = isoDay(f ? f.expires : x.expires);
		if (!expires) return null;
		const days = dayNo(expires) - dayNo(today(now));
		const remind = f ? remindDays(f.remind) : (Number.isInteger(x.remind) ? x.remind : REMIND_DEFAULT);
		const state = days < 0 ? 'expired' : remind > 0 && days <= remind ? 'soon' : 'ok';
		return { expires, days, remind, state };
	}

	const daysKey = (key, n) => `${key}.${n === 1 ? 'one' : 'other'}`;

	/** The tag of a list row: 'läuft in 9 Tagen ab' / 'abgelaufen' ({ cls: 'c-warn' | 'c-err', text }), or null. */
	function expiryTag(t, info, { short = false } = {}) {
		if (!info || info.state === 'ok') return null;
		if (info.state === 'expired') return { cls: 'c-err', text: t('vault.apikey.tag.expired') };
		if (info.days === 0) return { cls: 'c-warn', text: t(short ? 'vault.apikey.in.today' : 'vault.apikey.tag.today') };
		return { cls: 'c-warn', text: t(daysKey(short ? 'vault.apikey.in' : 'vault.apikey.tag.soon', info.days), { count: info.days }) };
	}

	/** The detail's „Läuft ab“ value: '14.12.2026 · in 9 Tagen' / '01.12.2026 · abgelaufen' / '05.03.2027'. */
	function expiryValue(t, info, locale) {
		if (!info) return '';
		const date = dayText(info.expires, locale);
		if (info.state === 'expired') return t('vault.apikey.row', { date, when: t('vault.apikey.tag.expired') });
		if (info.days <= Math.max(info.remind, 30)) {
			const when = info.days === 0 ? t('vault.apikey.in.today') : t(daysKey('vault.apikey.in', info.days), { count: info.days });
			return t('vault.apikey.row', { date, when });
		}
		return date;
	}

	/** Is this expiry to be pointed at (due, or expired while the reminder is on)? „Erinnerung ausschalten“ ends it. */
	const expiryDue = (x) => !!x && (x.state === 'soon' || (x.state === 'expired' && x.remind > 0));

	/** The notice above an API key's fields: { kind: 'warn' | 'err', text, hint } or null (no date, nothing due). */
	function expiryNotice(t, info, locale) {
		if (!expiryDue(info)) return null;
		const date = dayText(info.expires, locale);
		if (info.state === 'expired') {
			const ago = -info.days;
			return { kind: 'err', text: t(daysKey('vault.apikey.expiry.expired', ago), { count: ago, date }), hint: t('vault.apikey.expiry.expiredHint') };
		}
		const text = info.days === 0 ? t('vault.apikey.expiry.today', { date }) : t(daysKey('vault.apikey.expiry.soon', info.days), { count: info.days, date });
		return { kind: 'warn', text, hint: t('vault.apikey.expiry.soonHint') };
	}

	/** API keys to look at (expired, or due with the reminder on), not in the trash, by date. */
	function expiringEntries(entries, now = Date.now()) {
		return (entries || []).map((e) => ({ e, x: expiryOf(e, now) }))
			.filter(({ e, x }) => !e.trashed && expiryDue(x))
			.sort((a, b) => a.x.days - b.x.days || str(a.e.title).localeCompare(str(b.e.title), 'de', { sensitivity: 'base' }))
			.map(({ e }) => e);
	}

	/** The banner above the list: '1 API-Key ist abgelaufen, 2 laufen bald ab.' ('' when nothing is due). */
	function expiryBanner(t, entries, now = Date.now()) {
		let expired = 0;
		let soon = 0;
		for (const e of entries || []) {
			const x = !e.trashed && expiryOf(e, now);
			if (!expiryDue(x)) continue;
			if (x.state === 'expired') expired++;
			else soon++;
		}
		if (!expired && !soon) return '';
		if (expired && soon) return `${plural(t, 'vault.apikey.banner.expired', expired)}, ${plural(t, 'vault.apikey.banner.soonAlso', soon)}.`;
		return `${expired ? plural(t, 'vault.apikey.banner.expired', expired) : plural(t, 'vault.apikey.banner.soon', soon)}.`;
	}

	/** A row of the expiring list: 'AWS · Produktion · 14.12.2026' / 'GitHub · Produktion · seit 01.12.2026'. */
	function expiringSub(t, e, locale, now = Date.now()) {
		const x = expiryOf(e, now);
		const date = x ? dayText(x.expires, locale) : '';
		return [str(e.service), envLabel(t, e.environment), x && x.state === 'expired' ? t('vault.apikey.since', { date }) : date].filter(Boolean).join(' · ');
	}

	/** Scopes as chips: 'repo, workflow' / 'a b' → ['repo', 'workflow']. */
	const scopeList = (v) => str(v).split(/[,\s]+/).map((x) => x.trim()).filter(Boolean).slice(0, 40);

	/** The day a quick choice („90 Tage“) gives from today ('' for „Läuft nicht ab“). */
	function quickExpiry(choice, now = Date.now()) {
		const q = EXPIRY_QUICK.find(([k]) => k === choice);
		if (!q || !q[1]) return '';
		return addDays(today(now), q[1]);
	}

	/** Which quick choice a date is (from today), or null. */
	function quickChoiceOf(expires, now = Date.now()) {
		const d = isoDay(expires);
		if (!str(expires).trim()) return 'never';
		const q = EXPIRY_QUICK.find(([, n]) => n && addDays(today(now), n) === d);
		return q ? q[0] : null;
	}

	/** Can this API key be copied as environment variables (core envText)? */
	function envAvailable(data) {
		if (!data || data.type !== 'apikey' || !isObj(data.fields)) return false;
		const f = data.fields;
		if (presetOf(data) === 'aws') return !!(str(f.keyId).trim() || str(f.secret));
		return !!str(f.secret) && /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(str(f.envName).trim());
	}

	/** The draft after „Schlüssel erneuert?“: the new secret, the new expiry, „Zuletzt rotiert“ = today. */
	function rotated(data, secret, expires, now = Date.now()) {
		const d = JSON.parse(JSON.stringify(data || {}));
		d.fields = { ...(isObj(d.fields) ? d.fields : {}), secret: str(secret), rotated: today(now) };
		if (isoDay(expires)) d.fields.expires = isoDay(expires);
		else delete d.fields.expires;
		return d;
	}

	/** Notes that seem to hold API keys (summary `secretNotes`), not in the trash. */
	const secretNotes = (entries) => (entries || []).filter((e) => !e.trashed && e.type === 'note' && Number(e.secretNotes) > 0);

	/** The list a special filter shows: 'expiring' (by date) or 'secretNotes'; else null (the normal list). */
	function specialList(special, entries, now = Date.now()) {
		if (special === 'expiring') return expiringEntries(entries, now);
		if (special === 'secretNotes') return secretNotes(entries);
		return null;
	}

	// ── Strength ─────────────────────────────────────────────

	const STRENGTH = { weak: 1, fair: 2, strong: 3, very_strong: 4 };

	/** vault:strength / vault:generate answer → { level 0–4, cls, label, detail }. */
	function strengthView(res, password, t) {
		const pw = str(password);
		if (!pw || !res || !res.ok) return { level: 0, cls: '', label: '', detail: '' };
		const level = STRENGTH[res.strength] || 1;
		return {
			level,
			cls: ['', 'is-weak', 'is-fair', 'is-strong', 'is-very'][level],
			label: t(`vault.strength.${res.strength in STRENGTH ? res.strength : 'weak'}`),
			detail: Number(res.words) > 1
				? t('vault.strength.detail', { chars: Array.from(pw).length, words: Number(res.words) })
				: t('vault.strength.chars', { chars: Array.from(pw).length }),
		};
	}

	/** Master password form: { ok, hint key } (≥ 12 characters, not weak, both the same). */
	function masterCheck(password, repeat, res) {
		const pw = str(password);
		if (!pw) return { ok: false, hint: null };
		if (Array.from(pw).length < MIN_MASTER || !(res && res.ok && res.good)) return { ok: false, hint: 'vault.setup.pwRule' };
		if (!str(repeat)) return { ok: false, hint: null };
		if (pw !== str(repeat)) return { ok: false, hint: 'vault.setup.pwMismatch' };
		return { ok: true, hint: 'vault.setup.pwMatch' };
	}

	/** 'K7QF-2MXP-…' → ['K7QF', '2MXP', …]. */
	function recoveryGroups(key) {
		return str(key).toUpperCase().split(/[\s-]+/).filter(Boolean);
	}

	/** A typed recovery key with 56 characters (ignoring blanks and dashes)? */
	function recoveryComplete(text) {
		return str(text).replace(/[\s-]/g, '').length === 56;
	}

	// ── Errors ───────────────────────────────────────────────

	const ERROR_KEYS = {
		network: 'vault.err.offline', timeout: 'vault.err.offline', not_configured: 'vault.err.offline', offline: 'vault.err.offline',
		locked: 'vault.err.locked', wrong_password: 'vault.err.wrongPassword', recovery_key: 'vault.err.recoveryKey',
		weak_password: 'vault.err.weakPassword', read_only: 'vault.err.readOnly', forbidden: 'vault.err.forbidden',
		too_large: 'vault.err.tooLarge', last_manager: 'vault.err.lastManager', rekeying: 'vault.err.rekeying', key_check: 'vault.err.keyCheck', password_changed: 'vault.err.passwordChanged', account_gone: 'vault.err.accountGone', account_back: 'vault.err.accountBack', changed: 'vault.err.changed', import_password: 'vault.err.importPassword', safety: 'vault.err.safety',
		limit: 'vault.err.limit', exists: 'vault.err.exists', not_found: 'vault.err.notFound', no_account: 'vault.err.noAccount',
		empty: 'vault.err.empty', unsupported: 'vault.err.unsupported', remember_failed: 'vault.err.rememberFailed', copy_held: 'vault.err.copyHeld', user_key_damaged: 'vault.damaged.title', recovery_key_damaged: 'vault.err.recoveryDamaged',
		access_damaged: 'vault.err.accessDamaged', key_mismatch: 'vault.err.keyMismatch', not_damaged: 'vault.err.notDamaged', no_recovery_key: 'vault.newRk.gone',
		not_remembered: 'vault.err.rememberFailed', import_encrypted: 'vault.import.encrypted', import_unknown: 'vault.import.unknown',
		no_import: 'vault.import.unknown', no_setup: 'vault.err.setupGone', conflict: 'vault.err.conflict', invalid: 'vault.err.invalid',
		hello_cancelled: 'vault.err.helloCancelled', hello_locked: 'vault.err.helloLocked', hello_failed: 'vault.err.helloFailed',
		hello_invalid: 'vault.err.helloInvalid', hello_blocked: 'vault.hello.blocked', hello_unavailable: 'vault.err.helloUnavailable',
		hello_off: 'vault.err.helloOff', hello_on: 'vault.err.helloOn',
	};

	/** A failed answer ({ ok: false, code }) → one line for the page. */
	function errorText(res, t) {
		const code = str(res && res.code) || 'failed';
		const key = ERROR_KEYS[code];
		return key ? t(key) : t('vault.err.generic', { code });
	}

	// ── Changed while a form was open (vault:save → 'changed') ─

	// shown as they are; any other field (password, secret, PIN …) and the further fields only on request
	const OPEN_PARTS = new Set(['vaultId', 'title', 'type', 'fav', 'notes', 'urls', 'apps', 'tags', 'fields.username', 'fields.email', 'fields.ssid', 'fields.security', 'fields.name', 'fields.phone',
		'fields.address', 'fields.birthday', 'fields.holder', 'fields.expiry', 'fields.service', 'fields.environment', 'fields.scopes', 'fields.envName', 'fields.expires', 'fields.created', 'fields.rotated']);
	const PART_TEXT = { vaultId: 'vault.field.vault', title: 'vault.field.title', urls: 'vault.field.urls', apps: 'vault.field.apps', notes: 'vault.field.notes', tags: 'vault.field.tags', custom: 'vault.custom.title', match: 'vault.field.match', type: 'vaultChanged.type', fav: 'vaultChanged.fav', backup: 'vaultChanged.backup' };

	/** The name of a part ('title', 'fields.password', …). */
	function partLabel(part, data, t) {
		if (PART_TEXT[part]) return t(PART_TEXT[part]);
		const key = part.replace(/^fields\./, '');
		if (data && data.type === 'apikey') { const k = apikeyLabel(key, presetOf(data)); const x = t(k); if (x !== k) return x; }
		const x = t(fieldLabel(key));
		return x === fieldLabel(key) ? key : x;
	}

	function partText(part, data, t) {
		const v = part.startsWith('fields.') ? (data.fields || {})[part.slice(7)] : data[part];
		if (part === 'type') return t(`vault.type.${str(v)}`);
		if (part === 'fav') return v === true ? t('vault.field.on') : '';
		if (part === 'custom') return (Array.isArray(v) ? v : []).map((c) => `${str(c.name)}: ${str(c.value)}`).join('\n');
		if (part === 'backup') return v && Array.isArray(v.codes) ? v.codes.map((c) => str(c.c)).join('\n') : '';
		if (Array.isArray(v)) return v.map(str).join('\n');
		return v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v);
	}

	/** What was changed on both sides → [{ part, label, theirs, mine, secret }]. `vaultName(id)`, `vaultId`: the vault the form is for. */
	function changedRows(r, mine, t, { vaultName = () => '', vaultId = null } = {}) {
		const theirs = (r.entry && r.entry.data) || {};
		// moved to another vault meanwhile: "Meine Eingabe nehmen" would bring it back, so both names are shown
		return (r.parts || []).map((part) => (part === 'vaultId' ? { part, label: partLabel(part, mine, t), theirs: vaultName(r.entry && r.entry.vaultId), mine: vaultName(vaultId), secret: false } : { part, label: partLabel(part, mine, t), theirs: partText(part, theirs, t), mine: partText(part, mine, t), secret: !OPEN_PARTS.has(part) }));
	}

	/** Who changed it: a member of its vault, this person on another device, or not known. */
	function changedBy(entry, vaults, t) {
		const e = entry || {};
		if (e.byMe === true) return e.device ? t('vaultChanged.own', { device: e.device }) : t('vaultChanged.some');
		const v = (vaults || []).find((x) => x.id === e.vaultId);
		const m = v && (v.members || []).find((x) => x.userId === e.updatedBy);
		return m && m.name ? t('vaultChanged.by', { who: m.name }) : t('vaultChanged.some');
	}

	// ── Windows Hello ────────────────────────────────────────

	const HELLO_REASONS = {
		unsupported_os: 'vault.hello.reason.unsupported', remote_session: 'vault.hello.reason.remote',
		not_set_up: 'vault.hello.reason.notSetUp', no_protect: 'vault.hello.reason.noProtect',
		error: 'vault.hello.reason.error', unknown: 'vault.hello.reason.unknown',
	};

	/** Why Windows Hello cannot be used here (status().helloReason) → one line. */
	function helloReasonText(reason, t) {
		return t(HELLO_REASONS[str(reason)] || HELLO_REASONS.error);
	}

	/**
	 * Unlock screen / quick search: { primary (offer "Mit Windows Hello entsperren" first), hint (why not, or null),
	 * key (changes when the screen must be built again) }. Not known yet ('unknown') counts as usable: the prompt
	 * itself says when it is not.
	 */
	function helloView(status, t) {
		const st = status || {};
		if (st.hello !== true) return { primary: false, hint: null, key: 'off' };
		if (st.helloBlocked === true) return { primary: false, hint: t('vault.hello.blocked'), key: 'blocked' };
		if (st.helloAvailable === true || st.helloReason === 'unknown') return { primary: true, hint: null, key: 'on' };
		return { primary: false, hint: helloReasonText(st.helloReason, t), key: `na:${str(st.helloReason)}` };
	}

	/**
	 * The settings switch: { on, disabled, text, setup } — on may always be turned off; off only while Hello is
	 * usable here. setup: offer Windows' sign-in options (Hello not set up yet).
	 */
	function helloSetting(status, t) {
		const st = status || {};
		const on = st.hello === true;
		const usable = st.helloAvailable === true;
		const reason = usable ? null : str(st.helloReason) || 'error';
		let text = t('vault.hello.text');
		if (!usable) text = on ? `${t('vault.hello.text')} ${helloReasonText(reason, t)}` : helloReasonText(reason, t);
		return { on, disabled: !on && !usable, text, setup: !on && reason === 'not_set_up' };
	}

	// ── Wi-Fi networks nearby (Wi-Fi entries) ────────────────

	const WIFI_SECURITY = ['WPA3', 'WPA2/WPA3', 'WPA2', 'WPA', 'WEP', 'Offen'];
	const WIFI_ERRORS = {
		no_adapter: 'vault.wifi.err.noAdapter', service_off: 'vault.wifi.err.serviceOff', radio_off: 'vault.wifi.err.radioOff',
		location_denied: 'vault.wifi.err.location', failed: 'vault.wifi.err.failed',
	};

	/**
	 * Answer of vault.wifiScan() → what the panel shows:
	 * { kind: 'list', networks } | { kind: 'empty' } | { kind: 'error', code, title, text, settings }
	 * (settings: offer Windows' location settings). Networks keep only well-formed rows.
	 */
	function wifiScanView(res, t) {
		if (!res || res.ok !== true) {
			const code = str(res && res.code) || 'failed';
			const key = WIFI_ERRORS[code];
			return {
				kind: 'error',
				code,
				title: code === 'location_denied' ? t('vault.wifi.err.locationTitle') : null,
				text: key ? t(key) : errorText(res, t),
				settings: code === 'location_denied',
			};
		}
		const networks = (Array.isArray(res.networks) ? res.networks : [])
			.filter((n) => isObj(n) && typeof n.ssid === 'string' && n.ssid !== '')
			.map((n) => ({
				ssid: n.ssid,
				security: WIFI_SECURITY.includes(n.security) ? n.security : '',
				signal: Math.max(0, Math.min(100, Math.round(Number(n.signal) || 0))),
				connected: n.connected === true,
			}));
		return networks.length ? { kind: 'list', networks } : { kind: 'empty' };
	}

	/** Signal 0–100 → arcs of the Wi-Fi icon (0–3). */
	function wifiBars(signal) {
		const s = Number(signal) || 0;
		return s >= 75 ? 3 : s >= 50 ? 2 : s >= 25 ? 1 : 0;
	}

	/** Security for display: 'Offen' in the locale, '' → 'Sicherheit unbekannt'. */
	function wifiSecurityLabel(security, t) {
		if (security === 'Offen') return t('vault.wifi.open');
		return security || t('vault.wifi.unknown');
	}

	/** Second line of a row: 'WPA2 · Signal 78 %'. */
	function wifiRowSub(net, t) {
		return `${wifiSecurityLabel(net && net.security, t)} · ${t('vault.wifi.signal', { percent: (net && net.signal) || 0 })}`;
	}

	/** A picked network → the draft: name, security (when known), title while still empty. */
	function applyWifi(draft, net) {
		if (!draft || !net || !net.ssid) return draft;
		draft.fields = { ...(draft.fields || {}), ssid: net.ssid };
		if (net.security) draft.fields.security = net.security;
		if (!str(draft.title).trim()) draft.title = net.ssid;
		return draft;
	}

	// ── 2FA key from a QR code ("QR-Code scannen") ───────────

	const QR_SOURCES = ['screen', 'clipboard', 'file'];
	const QR_BUSY = { screen: 'vault.qr.busyScreen', clipboard: 'vault.qr.busyClipboard', file: 'vault.qr.busyFile' };
	const QR_NONE = { screen: 'vault.qr.err.noneScreen', clipboard: 'vault.qr.err.noneClipboard', file: 'vault.qr.err.noneFile' };
	const QR_ERRORS = {
		hotp: 'vault.qr.err.hotp', invalid_code: 'vault.qr.err.invalid', no_image: 'vault.qr.err.noImage', failed: 'vault.qr.err.failed',
	};

	const uriPart = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

	/** An otpauth://totp URI → { issuer, account } (issuer parameter, else the label's "Issuer:" prefix). */
	function totpQrInfo(uri) {
		const m = /^otpauth:\/\/totp\/?([^?#]*)(?:\?([^#]*))?/i.exec(str(uri).trim());
		if (!m) return { issuer: '', account: '' };
		const label = uriPart(m[1]);
		let issuer = '';
		for (const kv of str(m[2]).split('&')) {
			const i = kv.indexOf('=');
			if (i > 0 && kv.slice(0, i).toLowerCase() === 'issuer') { issuer = uriPart(kv.slice(i + 1).replace(/\+/g, ' ')).trim(); break; }
		}
		const c = label.indexOf(':');
		return { issuer: issuer || (c >= 0 ? label.slice(0, c).trim() : ''), account: (c >= 0 ? label.slice(c + 1) : label).trim() };
	}

	/** An e-mail address or a user name (no blanks, no ':'), worth putting into an empty user name field. */
	function looksLikeUser(account) {
		const a = str(account).trim();
		return /^[^\s@:]+@[^\s@:]+\.[^\s@:]+$/.test(a) || /^[A-Za-z0-9][\w.+-]{1,63}$/.test(a);
	}

	/** Busy text of a scan. */
	function totpQrBusy(source, t) {
		return t(QR_BUSY[source] || QR_BUSY.screen);
	}

	/**
	 * Answer of vault.totpQr(source) → what the dialog shows:
	 * { kind: 'list', codes: [{ uri, issuer, account, title, sub }] } | { kind: 'error', code, text } | { kind: 'cancelled' }.
	 * Only otpauth://totp URIs are kept (deduplicated); title / sub are for display (textContent only).
	 */
	function totpQrView(res, source, t) {
		const none = () => ({ kind: 'error', code: 'none_found', text: t(QR_NONE[source] || QR_NONE.screen) });
		if (!res || res.ok !== true) {
			const code = str(res && res.code) || 'failed';
			if (code === 'cancelled') return { kind: 'cancelled' };
			if (code === 'none_found') return none();
			if (code === 'unsupported') return { kind: 'error', code, text: t(source === 'file' ? 'vault.qr.err.unsupportedFile' : 'vault.qr.err.unsupportedScreen') };
			const key = QR_ERRORS[code];
			return { kind: 'error', code, text: key ? t(key) : errorText(res, t) };
		}
		const seen = new Set();
		const codes = [];
		for (const u of Array.isArray(res.uris) ? res.uris : []) {
			const uri = str(u).trim();
			if (!/^otpauth:\/\/totp[/?]/i.test(uri) || uri.length > 2048 || seen.has(uri)) continue;
			seen.add(uri);
			const { issuer, account } = totpQrInfo(uri);
			codes.push({ uri, issuer, account, title: issuer || account || t('vault.qr.unnamed'), sub: issuer && account !== issuer ? account : '' });
		}
		return codes.length ? { kind: 'list', codes } : none();
	}

	/**
	 * A picked code → the draft: the whole URI into the 2FA field (digits, period and algorithm stay in it), the
	 * title from issuer / account while empty, for logins the user name from the account while empty (when it looks
	 * like an e-mail address or user name).
	 */
	function applyTotpQr(draft, uri) {
		const u = str(uri).trim();
		if (!draft || !/^otpauth:\/\/totp[/?]/i.test(u)) return draft;
		const { issuer, account } = totpQrInfo(u);
		draft.fields = { ...(draft.fields || {}), totp: u };
		if (!str(draft.title).trim()) draft.title = issuer || account;
		if (draft.type === 'login' && !str(draft.fields.username).trim() && account && account.toLowerCase() !== issuer.toLowerCase() && looksLikeUser(account)) {
			draft.fields.username = account;
		}
		return draft;
	}

	// ── Vaults, roles, people ────────────────────────────────

	const roleLabel = (role) => `vault.role.${ROLES.includes(role) ? role : 'read'}`;
	const roleHint = (role) => `vault.roleHint.${ROLES.includes(role) ? role : 'read'}`;

	/** Vaults the person may save into (writable), personal first. */
	function writableVaults(vaults) {
		return (vaults || []).filter((v) => v.canWrite);
	}

	/** People one can add to a vault: not a member yet; with Vault first, then by name. */
	function candidates(people, members) {
		const inVault = new Set((members || []).map((m) => m.userId));
		return (people || []).filter((p) => !inVault.has(p.id))
			.sort((a, b) => (a.hasVault === b.hasVault ? str(a.name).localeCompare(str(b.name), 'de', { sensitivity: 'base' }) : a.hasVault ? -1 : 1));
	}

	/** 'Oma Ruth' → 'R'. */
	const initial = (name) => letter(name);

	// ── Emergency access ─────────────────────────────────────

	/** 48 → '48 Stunden', 168 → '7 Tage'. */
	function waitText(t, hours) {
		const h = Number(hours) || 0;
		if (h >= 48 && h % 24 === 0) return plural(t, 'vault.em.days', h / 24);
		return plural(t, 'vault.em.hours', h);
	}

	/** Time until `releaseAt` → '41 Std. 12 Min.' ('0 Std. 0 Min.' when past). */
	function remainingText(t, releaseAt, now = Date.now()) {
		const ms = msOf(releaseAt);
		const left = ms === null ? 0 : Math.max(0, ms - now);
		const min = Math.floor(left / 60000);
		return t('vault.em.remaining', { hours: Math.floor(min / 60), minutes: min % 60 });
	}

	const emStatusKey = (status) => `vault.em.status.${['ready', 'requested', 'granted'].includes(status) ? status : 'ready'}`;

	// ── Import ───────────────────────────────────────────────

	/** vault:import:parse answer → chips ['172 Logins', '21 mit 2FA', …] (zero counts left out). */
	function importChips(t, counts) {
		const c = counts || {};
		const out = [];
		for (const [k, key] of [['logins', 'vault.import.logins'], ['withTotp', 'vault.import.totp'], ['notes', 'vault.import.notes'], ['cards', 'vault.import.cards'], ['apikeys', 'vault.import.apikeys']]) {
			if (Number(c[k]) > 0) out.push(plural(t, key, Number(c[k])));
		}
		return out;
	}

	/** Entries that would be saved (duplicates skipped). */
	const importCount = (res) => Math.max(0, (Number(res && res.counts && res.counts.total) || 0) - (Number(res && res.duplicates) || 0));

	// ── Settings ─────────────────────────────────────────────

	/** Auto-lock choices as labels. */
	function autoLockChoices(t, choices) {
		return (Array.isArray(choices) && choices.length ? choices : AUTO_LOCK).map((m) => ({
			minutes: m,
			label: m === 0 ? t('vault.settings.autoLockNow') : plural(t, 'vault.settings.autoLockAfter', m),
		}));
	}

	// ── Push ─────────────────────────────────────────────────

	/**
	 * Where a Vault push (vault:push, or the context of a toast click) leads:
	 * { page: 'emergency' | 'vault' | 'home', vaultId, emergencyId }.
	 */
	function pushTarget(ctx) {
		const c = isObj(ctx) ? ctx : {};
		const vaultId = ID_RE.test(str(c.vaultId)) ? c.vaultId : null;
		const emergencyId = EMERGENCY_ID_RE.test(str(c.emergencyId)) ? c.emergencyId : null;
		if (c.page === 'emergency' || c.topic === 'emergency') return { page: 'emergency', vaultId: null, emergencyId };
		if (c.topic === 'share' && vaultId) return { page: 'vault', vaultId, emergencyId: null };
		return { page: 'home', vaultId, emergencyId: null };
	}

	/** An inbox entry from Vault → push context (like core utils/vault.js pushContext), else null. */
	function entryContext(n) {
		if (!isObj(n)) return null;
		const topic = str(n.topic);
		const data = isObj(n.data) ? n.data : {};
		if (!topic.startsWith(TOPIC_PREFIX) && data.route !== APP_ROUTE) return null;
		const v = isObj(data.vault) ? data.vault : {};
		const fromTopic = topic.startsWith(TOPIC_PREFIX) ? topic.slice(TOPIC_PREFIX.length) : '';
		const tp = PUSH_TOPICS.includes(fromTopic) ? fromTopic : PUSH_TOPICS.includes(v.topic) ? v.topic : null;
		return {
			topic: tp,
			event: PUSH_EVENTS.includes(v.event) ? v.event : null,
			vaultId: ID_RE.test(str(v.vault)) ? v.vault : null,
			emergencyId: EMERGENCY_ID_RE.test(str(v.emergency)) ? v.emergency : null,
			page: tp === 'emergency' ? 'emergency' : 'home',
		};
	}

	// ── Wi-Fi shares (plugin gatecontrol-vault 1.4.0) ───────
	// A Wi-Fi entry shown on the wall tablet or the portal's start page for a while. Main (core VaultService.wifiShare)
	// builds the copy from the decrypted entry; the page only names the entry, the target and the duration, and gets
	// back where, how long, who and whether a share still shows what the entry holds (`current`).

	const SHARE_TARGETS = ['wall', 'portal'];
	const SHARE_DURATIONS = ['5m', '1h', '24h', 'forever'];
	const SHARE_ERRORS = {
		no_wall: 'vault.wifiShare.err.noWall', unavailable: 'vault.wifiShare.err.unavailable', rate_limited: 'vault.wifiShare.err.rateLimited',
		limit: 'vault.wifiShare.err.limit', conflict: 'vault.wifiShare.err.trashed',
	};

	/** A failed share call → one line (the share's own codes first). */
	function shareErrorText(res, t) {
		const key = SHARE_ERRORS[str(res && res.code)];
		return key ? t(key) : errorText(res, t);
	}

	/** Time left of a share: "noch 4:59", "noch 5 Std.", "noch 3 Tage", "bis sie beendet wird", "abgelaufen". */
	function shareLeftText(t, expiresAt, nowMs) {
		if (!expiresAt) return t('vault.wifiShare.forever');
		const ms = Date.parse(expiresAt) - nowMs;
		if (!(ms > 0)) return t('vault.wifiShare.expired');
		const sec = Math.floor(ms / 1000);
		if (sec < 3600) return t('vault.wifiShare.leftMin', { time: `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}` });
		if (sec < 2 * 86400) return t('vault.wifiShare.leftHours', { n: Math.ceil(sec / 3600) });
		return t('vault.wifiShare.leftDays', { n: Math.ceil(sec / 86400) });
	}

	/** vault:wifi-shares → { shares: [{ id, target, expiresAt, createdBy, canEnd, current }], targets: { wall, portal } }. */
	function shareView(res) {
		const r = isObj(res) ? res : {};
		const shares = (Array.isArray(r.shares) ? r.shares : [])
			.filter((x) => isObj(x) && EMERGENCY_ID_RE.test(str(x.id)) && SHARE_TARGETS.includes(x.target))
			.map((x) => ({ id: x.id, target: x.target, expiresAt: typeof x.expiresAt === 'string' ? x.expiresAt : null, createdBy: str(x.createdBy), canEnd: x.canEnd === true, current: x.current !== false }));
		const tg = isObj(r.targets) ? r.targets : {};
		return { shares, targets: { wall: tg.wall === true, portal: tg.portal !== false } };
	}

	/** The targets a writer may still start (one share per target; the wall only with the Familie plugin). */
	function shareStarts(view, writable) {
		if (!writable || !view) return [];
		return SHARE_TARGETS.filter((tg) => !view.shares.some((x) => x.target === tg) && (tg !== 'wall' || view.targets.wall));
	}

	/** Can this entry be shared at all? A Wi-Fi entry with a network name. */
	function wifiShareable(data) {
		return isObj(data) && data.type === 'wifi' && isObj(data.fields) && typeof data.fields.ssid === 'string' && data.fields.ssid !== '';
	}

	/** Screen of the page from status(): what the person sees first. */
	function gate(status) {
		const st = status || {};
		if (st.state === 'unavailable') return 'unavailable';
		if (st.state !== 'available') return st.state === 'error' ? 'error' : 'loading';
		if (st.setupPending) return 'setup';
		if (st.account === 'none') return 'intro';
		if (st.account !== 'ready') return 'loading';
		if (!st.unlocked) return 'unlock';
		if (st.recovering) return 'newpw';
		return 'home';
	}

	return {
		TYPES, ROLES, AUTO_LOCK, WAIT_CHOICES, FIELDS, APP_ROUTE, MIN_MASTER, MAX_IMPORT_BYTES,
		PRESETS, ENVIRONMENTS, REMIND, REMIND_DEFAULT, EXPIRY_QUICK,
		plural, letter, tone, hashCode, when, clockOf, minSec, headerText, lockText,
		vaultNames, rowSub, entrySub, isKnown, envLabel, matches, filterEntries, sections, filterChips,
		MAX_TAGS, MAX_TAG_CHARS, cleanTag, tagKey, compareTags, normalizeTags, tagsEditable, entryTags, tagIndex, topTags, canonicalTag,
		retagTarget, tagSuggestions, addTag, tagFilterOn, tagMatch, tagBar, rowTags, tagWhere, sharedWith, retagInfo, retagDone, tagEmptyText,
		importTagKey,
		presetOf, apikeyLabel, presetCustom, applyPreset, applyDetection, detectHint, isoDay, today, addDays, dayText, remindDays,
		expiryOf, expiryTag, expiryValue, expiryNotice, expiringEntries, expiryBanner, expiringSub, scopeList, quickExpiry, quickChoiceOf,
		envAvailable, rotated, secretNotes, specialList,
		quickSearch, quickKey, quickCommand, moveSelection, prettyCode,
		fieldLabel, fieldOn, detailRows, mask, maskedNumber, changedText,
		emptyDraft, draftFrom, draftToData, draftError, draftChanged, openableUrl, matchChoice, matchShown, setMatch,
		exactHost, hostFit, looksLikeAddress,
		strengthView, masterCheck, recoveryGroups, recoveryComplete,
		errorText, changedRows, changedBy, partLabel, helloReasonText, helloView, helloSetting, wifiScanView, wifiBars, wifiSecurityLabel, wifiRowSub, applyWifi,
		QR_SOURCES, totpQrInfo, looksLikeUser, totpQrBusy, totpQrView, applyTotpQr,
		roleLabel, roleHint, writableVaults, candidates, initial,
		waitText, remainingText, emStatusKey, importChips, importCount, autoLockChoices,
		pushTarget, entryContext, gate,
		SHARE_TARGETS, SHARE_DURATIONS, shareErrorText, shareLeftText, shareView, shareStarts, wifiShareable,
	};
});
