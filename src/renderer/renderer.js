/**
 * GateControl Client – Renderer
 * UI-Logik und State Management
 */

const { tunnel, server, config, killSwitch, rdpAllow, autostart, logs, update, services, traffic, dns, shell, peer, permissions, onPortalUrl, portal, getVersion, getDeviceId, window: win, locale, policy: clientPolicy, notify: notifyApi, chat: chatApi, school: schoolApi, gatedrop: gatedropApi, vault: vaultApi, signin: signinApi } = window.gatecontrol;
const { t } = window.gatecontrol.i18n;

// Aktive Berechtigungen (werden beim Connect geladen)
let activePermissions = { services: true, traffic: true, dns: true };

// Portal URL (pushed from main on connect/disconnect)
let currentPortalUrl = null;
// Auto-update: ready update, "later" clicked, server policy (channel /
// minimum version / mandatory, assigned by the server, read-only here).
let pendingUpdate = null;
let updateCardHidden = false;
let updateInstalling = false;     // "installieren" clicked, waiting for the installer
let updateInstallError = null;    // why the installer did not start (shown in the card)
let updatePolicy = null;
// Client policy from the server (core ClientPolicyService state):
// { fetched, managed, policy, locks, splitModes }. Unmanaged until loaded.
let policyState = { fetched: false, managed: false, policy: null, locks: {}, splitModes: ['off', 'include'] };

// ── DOM-Elemente ─────────────────────────────────────────
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

const el = {
	// Status
	hero:         $('#hero'),
	statusLabel:  $('#status-label'),
	heroSub:      $('#hero-sub'),
	heroError:    $('#hero-error'),
	heroProgress: $('#hero-progress'),
	heroTip:      $('#hero-tip'),
	heroLogBtn:   $('#hero-log-btn'),
	heroCancelBtn: $('#hero-cancel-btn'),
	connectBtn:   $('#connect-btn'),
	portalBtn:    $('#portal-btn'),
	statEndpoint: $('#stat-endpoint'),
	statHandshake: $('#stat-handshake'),
	statUptime:   $('#stat-uptime'),
	statRx:       $('#stat-rx'),
	statTx:       $('#stat-tx'),
	statRxSpeed:  $('#stat-rx-speed'),
	statTxSpeed:  $('#stat-tx-speed'),
	killswitchToggle: $('#killswitch-toggle'),
	killswitchQuick:  $('#killswitch-quick'),
	ksChip:       $('#ks-chip'),
	routingBtn:   $('#routing-btn'),
	rdpAllowToggle: $('#rdp-allow-toggle'),

	// Seitenleiste & Statusleiste
	sideDot:      $('#side-dot'),
	sideLabel:    $('#side-conn-label'),
	sideSub:      $('#side-conn-sub'),
	sideToggle:   $('#side-conn-toggle'),
	sideServer:   $('#side-server'),
	sbDot:        $('#sb-dot'),
	sbLabel:      $('#sb-label'),
	sbEndpoint:   $('#sb-endpoint'),
	sbKs:         $('#sb-ks'),
	sbRate:       $('#sb-rate'),
	overviewSub:  $('#overview-sub'),

	// Settings
	serverUrl:    $('#server-url'),
	apiKey:       $('#api-key'),
	serverStatus: $('#server-status'),
	optAutostart: $('#opt-autostart'),
	optMinimized: $('#opt-minimized'),
	optAutoconnect: $('#opt-autoconnect'),
	optCheckInterval: $('#opt-check-interval'),
	optPollInterval:  $('#opt-poll-interval'),
	optSplitTunnel: $('#opt-split-tunnel'),
	optSplitRoutes: $('#opt-split-routes'),
	splitRoutesSection: $('#split-routes-section'),

	// Logs
	logOutput:    $('#log-output'),
	logEmpty:     $('#log-empty'),
	logCount:     $('#log-count'),
	logSearch:    $('#log-search'),
};

// ── State ────────────────────────────────────────────────
let state = {
	status: 'disconnected',
	connected: false,
};

// Gespeicherte Werte, die mehrere Ansichten brauchen
const view = {
	serverUrl: '',
	splitTunnel: false,
	splitRoutes: '',
	autoConnect: true,
	dnsState: 'idle', // idle | busy | pass | fail | error
	dnsServers: [],
	servicesList: [],
	trafficData: null,
	usagePeriod: 'last7d',
	logLines: [],
	version: '',
	deviceId: undefined, // kurze Geräte-ID; null = nicht verfügbar
};

// ── Version ──────────────────────────────────────────────
getVersion().then(v => {
	view.version = v;
	const vEl = document.getElementById('app-version');
	if (vEl) vEl.textContent = `v${v}`;
	renderAboutVersion();
});

// ── Geräte-ID ────────────────────────────────────────────
// Nur die Kurzform (erste 8 Hex des Machine-Fingerprints), wie auf der
// Benutzer-Seite des Servers („Gerätebindung“). null = nicht verfügbar.
Promise.resolve()
	.then(() => getDeviceId())
	.then(id => { view.deviceId = typeof id === 'string' && /^[0-9a-f]{8}$/.test(id) ? id : null; })
	.catch(() => { view.deviceId = null; })
	.then(() => renderAboutVersion());

function renderAboutVersion() {
	const about = $('#about-version');
	if (about && view.version) about.textContent = t('ui.settings.version', { version: view.version });
	const idEl = $('#about-device-id');
	if (idEl && view.deviceId !== undefined) {
		idEl.textContent = t('ui.settings.deviceId', { id: view.deviceId ? `${view.deviceId}…` : t('ui.settings.deviceIdUnavailable') });
	}
}

// ── Theme ────────────────────────────────────────────────
// Gespeicherte Werte: 'dark' | 'light' | 'system' (System folgt prefers-color-scheme)
let themeMode = 'dark';
const systemDark = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

function resolveTheme(mode) {
	if (mode === 'system') return systemDark && !systemDark.matches ? 'light' : 'dark';
	return mode === 'light' ? 'light' : 'dark';
}

function applyTheme(mode) {
	themeMode = ['dark', 'light', 'system'].includes(mode) ? mode : 'dark';
	const resolved = resolveTheme(themeMode);
	document.documentElement.setAttribute('data-theme', resolved);
	document.querySelectorAll('.theme-btn').forEach(btn => {
		btn.classList.toggle('active', btn.dataset.theme === themeMode);
		btn.setAttribute('aria-pressed', btn.dataset.theme === themeMode ? 'true' : 'false');
	});
	const themeBtn = $('#btn-theme');
	if (themeBtn) {
		const label = t(resolved === 'light' ? 'ui.titlebar.themeDark' : 'ui.titlebar.themeLight');
		themeBtn.title = label;
		themeBtn.setAttribute('aria-label', label);
	}
	redrawBandwidthGraph();
}

systemDark?.addEventListener?.('change', () => {
	if (themeMode === 'system') applyTheme('system');
});

config.get('app.theme').then(theme => {
	applyTheme(theme || 'dark');
});

$('#btn-theme').addEventListener('click', () => {
	const next = resolveTheme(themeMode) === 'light' ? 'dark' : 'light';
	applyTheme(next);
	config.set('app.theme', next);
});

// ── Navigation ───────────────────────────────────────────
$$('.nav-btn').forEach(btn => {
	btn.addEventListener('click', () => {
		const page = btn.dataset.page;
		navigateTo(page);
	});
});

let currentPage = 'status';
let chatView = null; // chat-view.js instance (CHATS section below)
let schoolView = null; // school-view.js instance (SCHULE section below)
let gatedropView = null; // gatedrop-view.js instance (GATEDROP section below)
let vaultView = null; // vault-view.js instance (VAULT section below)
let dnsView = null; // dns-view.js instance: the card "DNS-Schutz" on "Übersicht" (DNS-SCHUTZ section below)
let dnsPages = null;
let dnsConn = null; // the tunnel state the card was last told
let notifyRoutesView = null; // notify-routes.js in Settings › Benachrichtigungen

function navigateTo(page) {
	if (!$(`#page-${page}`)) page = 'status';
	const prev = currentPage;
	currentPage = page;
	$$('.nav-btn').forEach(b => {
		const on = b.dataset.page === page;
		b.classList.toggle('active', on);
		if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
	});

	$$('.page').forEach(p => p.classList.remove('active'));
	$(`#page-${page}`)?.classList.add('active');
	$('#pages').scrollTop = 0;

	// Logs laden wenn Tab gewechselt
	if (page === 'logs') refreshLogs();
	if (page === 'status') redrawBandwidthGraph();
	// DNS-Schutz: the status is asked more often while the card is on screen
	if (page === 'status' && prev !== 'status') { dnsView?.show(); dnsPages?.show(); }
	else if (prev === 'status' && page !== 'status') { dnsView?.hide(); dnsPages?.hide(); }
	if (page === 'inbox') renderInbox();
	// Chats: "active" / read marks only while the page is shown
	if (page === 'chats' && prev !== 'chats') chatView?.show();
	else if (prev === 'chats' && page !== 'chats') chatView?.hide();
	// Schule: loads when shown (the timetable of this / next week)
	if (page === 'schule' && prev !== 'schule') schoolView?.show();
	else if (prev === 'schule' && page !== 'schule') schoolView?.hide();
	// GateDrop: the lists load when shown
	if (page === 'gatedrop' && prev !== 'gatedrop') gatedropView?.show();
	else if (prev === 'gatedrop' && page !== 'gatedrop') gatedropView?.hide();
	// Vault: footer in the status bar, secrets leave the screen with the page
	if (page === 'vault' && prev !== 'vault') vaultView?.show();
	else if (prev === 'vault' && page !== 'vault') vaultView?.hide();
	// Company sign-in: offered for the server in "Server-URL"; a waiting browser sign-in ends with the page
	if (page === 'settings' && prev !== 'settings') lookupSignin({ keep: true });
	else if (prev === 'settings' && page !== 'settings') cancelSignin();
}

// Navigation aus dem Main Process
window.gatecontrol.onNavigate((page) => navigateTo(page));

$('#services-all-btn').addEventListener('click', () => navigateTo('services'));
el.heroLogBtn.addEventListener('click', () => navigateTo('logs'));
el.routingBtn.addEventListener('click', () => {
	navigateTo('settings');
	selectSettingsTab('split');
});

// Einstellungs-Unterseiten
$$('.set-tab').forEach(btn => {
	btn.addEventListener('click', () => selectSettingsTab(btn.dataset.tab));
});

function selectSettingsTab(tab) {
	$$('.set-tab').forEach(b => {
		const on = b.dataset.tab === tab;
		b.classList.toggle('on', on);
		if (on) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
	});
	$$('.set-panel').forEach(p => p.classList.toggle('active', p.id === `set-${tab}`));
	const body = $('.settings-body');
	if (body) body.scrollTop = 0;
}

// ── i18n / DOM Update ────────────────────────────────────
function updateDOM() {
	document.querySelectorAll('[data-i18n]').forEach(node => {
		node.textContent = t(node.dataset.i18n);
	});
	document.querySelectorAll('[data-i18n-placeholder]').forEach(node => {
		node.placeholder = t(node.dataset.i18nPlaceholder);
	});
	document.querySelectorAll('[data-i18n-title]').forEach(node => {
		node.title = t(node.dataset.i18nTitle);
	});
	document.querySelectorAll('[data-i18n-aria]').forEach(node => {
		node.setAttribute('aria-label', t(node.dataset.i18nAria));
	});
	document.documentElement.lang = window.gatecontrol.i18n.getLocale();
	applyTheme(themeMode);
	renderAboutVersion();
	renderDns();
	renderRouting();
	renderServices();
	renderTraffic();
	renderLogs();
	renderUpdateCard();
	renderInbox();
	renderNotifySettings();
	chatView?.relabel();
	schoolView?.relabel();
	gatedropView?.relabel();
	vaultView?.relabel();
	dnsView?.relabel();
	dnsPages?.relabel();
	notifyRoutesView?.render();
}

// Locale Init
locale.get().then(loc => {
	locale.set(loc);
	const selectEl = document.querySelector('#locale-select');
	if (selectEl) selectEl.value = loc;
	updateDOM();
	updateUI();
});

locale.onChange((loc) => {
	const selectEl = document.querySelector('#locale-select');
	if (selectEl) selectEl.value = loc;
	updateDOM();
	updateUI();
	applyPolicyUi();
});

const localeSelect = document.querySelector('#locale-select');
if (localeSelect) {
	localeSelect.addEventListener('change', (e) => {
		locale.set(e.target.value);
	});
}

// ── Titlebar ─────────────────────────────────────────────
$('#btn-minimize').addEventListener('click', () => win.minimize());
$('#btn-maximize').addEventListener('click', () => win.toggleMaximize?.());
$('#btn-close').addEventListener('click', () => win.close());

// ── Tunnel State Updates ─────────────────────────────────
tunnel.onState((newState) => {
	const redirected = state.redirectedTo;
	state = { ...state, ...newState };
	if (state.redirectedTo !== redirected) renderRedirect(); // not with every stats broadcast: the button keeps the focus
	if (isConnected() && activePermissions.traffic) {
		pushBandwidthSample(state.rxSpeed || 0, state.txSpeed || 0);
	} else if (!isConnected()) {
		resetBandwidthGraph();
	}
	updateUI();
});

// Initial Status laden
tunnel.getStatus().then(async (s) => {
	if (s) {
		state = { ...state, ...s };
		renderRedirect();
		updateUI();
		if (s.connected) {
			await loadPermissions();
			applyPermissions();
		}
	}
});

function isConnected() {
	return !!(state.connected || state.status === 'connected');
}

function uiState() {
	if (isConnected()) return 'on';
	if (state.status === 'connecting' || state.status === 'reconnecting') return 'connecting';
	if (state.status === 'error') return 'error';
	return 'off';
}

// ── UI Update ────────────────────────────────────────────
const STATE_COLORS = { on: 'var(--acc)', off: 'var(--faint)', connecting: 'var(--warn)', error: 'var(--err)' };
const STATE_HALOS = { on: 'var(--acc-bg)', off: 'transparent', connecting: 'var(--warn-bg)', error: 'var(--err-bg)' };

function updateUI() {
	const { status, endpoint, handshake, rxBytes, txBytes, rxSpeed, txSpeed, killSwitch: ks, blocking } = state;
	const ui = uiState();
	const connected = ui === 'on';
	const host = hostOf(view.serverUrl) || hostOf(endpoint) || '';

	// DNS-Schutz: the card notes that only a connected device is filtered
	if (dnsConn !== connected) { dnsConn = connected; dnsView?.connection(); }

	const turnsOff = ui === 'on' || ui === 'connecting';
	if (turnsOff !== switchTurnsOff) { switchTurnsOff = turnsOff; switchSince = performance.now(); }

	// Hero
	el.hero.dataset.state = ui;
	const btnText = el.connectBtn.querySelector('.connect-btn-text');
	el.connectBtn.classList.toggle('connected', connected);
	el.connectBtn.classList.toggle('connecting', ui === 'connecting');
	el.heroProgress.hidden = ui !== 'connecting';
	el.heroLogBtn.hidden = ui !== 'error';
	// no VPN and the kill switch goes on blocking: cancelling lifts that, unless the policy prescribes the one or the other
	const cancelLifts = policyState.policy?.killSwitch !== 'required' && !policyState.locks.disconnect;
	el.heroCancelBtn.hidden = !((ui === 'error' || ui === 'off') && blocking && cancelLifts);
	const blockedText = () => t(cancelLifts ? 'ui.hero.subOffKsCancel' : 'ui.hero.subOffKs');
	el.heroTip.hidden = !(ui === 'off' && !view.autoConnect);
	el.heroError.hidden = ui !== 'error' || !state.error;

	if (ui === 'on') {
		el.statusLabel.textContent = t('ui.hero.on');
		el.heroSub.textContent = host ? t('ui.hero.subOn', { host }) : t('ui.hero.subOnNoHost');
		btnText.textContent = t('action.disconnect');
	} else if (ui === 'connecting') {
		el.statusLabel.textContent = status === 'reconnecting' ? t('status.reconnecting') : t('status.connecting');
		el.heroSub.textContent = t('ui.hero.subConnecting');
		btnText.textContent = t('action.cancel');
	} else if (ui === 'error') {
		el.statusLabel.textContent = t('ui.hero.error');
		el.heroSub.textContent = blocking ? blockedText() : t('ui.hero.subError');
		btnText.textContent = t('ui.hero.retry');
		el.heroError.textContent = '';
		if (state.error) {
			const strong = document.createElement('strong');
			strong.textContent = t('notify.connectionError') + '. ';
			el.heroError.appendChild(strong);
			el.heroError.appendChild(document.createTextNode(String(state.error)));
		}
	} else {
		el.statusLabel.textContent = t('ui.hero.off');
		el.heroSub.textContent = blocking ? blockedText() : t('ui.hero.subOff');
		btnText.textContent = t('action.connect');
	}

	// Seitenleiste
	const label = ui === 'on' ? t('status.connected')
		: ui === 'connecting' ? (status === 'reconnecting' ? t('status.reconnecting') : t('status.connecting'))
		: ui === 'error' ? t('ui.conn.error')
		: t('status.disconnected');
	el.sideLabel.textContent = label;
	el.sideDot.style.background = STATE_COLORS[ui];
	el.sideDot.style.boxShadow = `0 0 0 4px ${STATE_HALOS[ui]}`;
	el.sideDot.classList.toggle('pulse', ui === 'connecting');
	el.sideToggle.classList.toggle('on', ui === 'on');
	el.sideToggle.classList.toggle('busy', ui === 'connecting');
	el.sideToggle.setAttribute('aria-pressed', ui === 'on' ? 'true' : 'false');
	// Always-on policy: no manual disconnect
	const disconnectLocked = !!policyState.locks.disconnect && (ui === 'on' || ui === 'connecting');
	el.sideToggle.disabled = disconnectLocked;
	el.connectBtn.disabled = disconnectLocked;
	el.connectBtn.title = disconnectLocked ? t('policy.disconnectLocked') : '';
	el.sideToggle.title = disconnectLocked ? t('policy.disconnectLocked') : ui === 'connecting' ? t('action.cancel') : '';
	updateSideSub();

	// Stats
	el.statEndpoint.textContent = endpoint || '—';
	el.statHandshake.textContent = handshake || '—';
	el.statRx.textContent = formatBytes(rxBytes || 0);
	el.statTx.textContent = formatBytes(txBytes || 0);
	updateUptime();

	// Speed + Graph (nur wenn traffic-Berechtigung)
	const showRates = connected && activePermissions.traffic;
	el.statRxSpeed.textContent = showRates ? (formatSpeed(rxSpeed || 0) || '0 B/s') : '—';
	el.statTxSpeed.textContent = showRates ? (formatSpeed(txSpeed || 0) || '0 B/s') : '—';

	// Durchsatz-Karte: nur mit traffic-Berechtigung; Platzhalter solange nicht verbunden
	const bwSection = $('#bandwidth-section');
	if (bwSection) bwSection.hidden = connected && !activePermissions.traffic;
	$('#bandwidth-chart').hidden = !showRates;
	$('#bandwidth-empty').hidden = showRates;
	if (showRates) redrawBandwidthGraph();

	// Kill-Switch
	el.killswitchToggle.checked = ks || false;
	el.killswitchQuick.checked = ks || false;
	el.ksChip.className = `chip chip-icon ${ks && blocking !== false ? 'c-ok' : 'c-warn'}`;

	// RDP Allow
	el.rdpAllowToggle.checked = state.rdpAllow || false;

	// Statusleiste
	el.sbDot.style.background = STATE_COLORS[ui];
	el.sbLabel.textContent = label;
	el.sbEndpoint.textContent = connected ? host : '';
	// what the person wants, and where it differs, whether it blocks now
	el.sbKs.textContent = ks ? t(blocking === false ? 'ui.killswitch.idle' : 'ui.statusbar.ksOn') : t(blocking ? 'ui.killswitch.still' : 'ui.statusbar.ksOff');
	el.sbRate.textContent = showRates
		? `↓ ${formatSpeed(rxSpeed || 0) || '0 B/s'}  ↑ ${formatSpeed(txSpeed || 0) || '0 B/s'}`
		: '';

	// Dienste: nur mit aktivem Tunnel öffnen
	renderServices();

	// Portal button visibility
	showCrash(state);
	togglePortalBtn();
}

// Nach einem Absturz: kein VPN, und der Kill-Switch sperrt weiter. „Gesperrt lassen“ gilt bis zum nächsten Start.
let crashAnswered = false;
let crashBusy = false; // gerade wird freigegeben: Der Hinweis bleibt, bis klar ist, ob es ging
function showCrash(state) {
	const dlg = $('#crash-dialog');
	if (crashBusy) return;
	if (!$('#crash-err').hidden) {
		if (state.blocking && !state.connected) return; // das Freigeben ging nicht, das steht dort
		$('#crash-err').hidden = true;
	}
	const show = state.afterCrash === true && !!state.blocking && !crashAnswered;
	if (show === !dlg.hidden) return;
	$('#crash-required').hidden = policyState.policy?.killSwitch !== 'required';
	dlg.hidden = !show;
	if (show) $('#crash-keep').focus();
}
$('#crash-keep').addEventListener('click', () => { crashAnswered = true; $('#crash-err').hidden = true; $('#crash-dialog').hidden = true; });
$('#crash-free').addEventListener('click', async () => {
	const b = $('#crash-free');
	b.disabled = true;
	crashBusy = true;
	const r = await window.gatecontrol.freeInternet().catch(() => null);
	crashBusy = false;
	b.disabled = false;
	$('#crash-err').hidden = !!(r?.ok || r?.late);
	if (!r?.ok && !r?.late) return; // es sperrt noch: der andere Weg steht im Hinweis
	crashAnswered = true;
	$('#crash-dialog').hidden = true;
});

function updateSideSub() {
	const ui = uiState();
	const host = hostOf(view.serverUrl) || hostOf(state.endpoint) || '';
	let sub;
	if (ui === 'on') sub = formatDuration(state.connectedSince) || host;
	else if (ui === 'error') sub = state.error || host;
	else sub = host || t('ui.conn.notConfigured');
	el.sideSub.textContent = sub || '—';
	el.sideSub.title = sub || '';
}

function updateUptime() {
	el.statUptime.textContent = isConnected() ? (formatDuration(state.connectedSince) || '—') : '—';
}

// Laufzeit sekündlich aktualisieren
setInterval(() => {
	if (!isConnected()) return;
	updateUptime();
	updateSideSub();
}, 1000);

function renderOverviewHeader() {
	const host = hostOf(view.serverUrl);
	el.overviewSub.textContent = host ? t('ui.overview.sub', { host }) : t('ui.overview.subNone');
	el.sideServer.textContent = host || '—';
	el.sideServer.title = view.serverUrl || '';
}

// ── Connect Button ───────────────────────────────────────
// What the button and the switch do changes under the pointer, between connecting and cancelling / disconnecting. The second
// click of a double click, and one that comes right after the change, still meant what was there before.
const SETTLE_MS = 700;
let switchTurnsOff = null;
let switchSince = 0;
/** detail: 0 from the keyboard, 2 and more in a double click */
for (const el2 of [el.connectBtn, el.sideToggle]) el2.addEventListener('keydown', (e) => { if (e.repeat) e.preventDefault(); }); // a key held down counts once
const meant = (e) => e.detail === 0 || (e.detail === 1 && performance.now() - switchSince >= SETTLE_MS);

/** Verbinden, trennen; solange verbunden oder neu verbunden wird: abbrechen. */
async function toggleConnection() {
	const ui = uiState();
	if (ui === 'on' || ui === 'connecting') {
		if (policyState.locks.disconnect) return;
		await tunnel.disconnect();
	} else {
		await tunnel.connect();
	}
}

el.connectBtn.addEventListener('click', (e) => { if (meant(e)) toggleConnection(); });
el.heroCancelBtn.addEventListener('click', () => tunnel.disconnect());
el.sideToggle.addEventListener('click', (e) => { if (meant(e)) toggleConnection(); });
$('#services-connect-btn').addEventListener('click', () => { if (uiState() !== 'connecting') toggleConnection(); });

// ── Portal Button ────────────────────────────────────────
function togglePortalBtn() {
	const show = !!(currentPortalUrl && state.connected);
	el.portalBtn?.toggleAttribute('hidden', !show);
}

onPortalUrl?.((url) => {
	currentPortalUrl = url;
	renderNotifyQuiet();
	togglePortalBtn();
});

el.portalBtn?.addEventListener('click', () => {
	// Main fetches a fresh one-time login link and falls back to the portal URL.
	if (currentPortalUrl) portal.open();
});

// ── Kill-Switch Toggle ───────────────────────────────────
function onKillSwitchChange(e) {
	const on = e.target.checked;
	state = { ...state, killSwitch: on };
	updateUI();
	killSwitch.toggle(on);
}
el.killswitchToggle.addEventListener('change', onKillSwitchChange);
el.killswitchQuick.addEventListener('change', onKillSwitchChange);

// ── RDP Allow Toggle ─────────────────────────────────────
el.rdpAllowToggle.addEventListener('change', (e) => {
	rdpAllow.toggle(e.target.checked);
});

// ── Settings: Server ─────────────────────────────────────
// Laden
config.getAll().then(cfg => {
	if (!cfg) return;
	el.serverUrl.value = cfg.server?.url || '';
	el.apiKey.value = cfg.server?.apiKey || '';
	el.optAutostart.checked = autostartAvailable && (cfg.app?.startWithWindows ?? true);
	el.optMinimized.checked = cfg.app?.startMinimized ?? true;
	applyTheme(cfg.app?.theme || 'dark');
	el.optAutoconnect.checked = cfg.tunnel?.autoConnect ?? true;
	el.optCheckInterval.value = cfg.app?.checkInterval ?? 30;
	el.optPollInterval.value = cfg.app?.configPollInterval ?? 300;
	el.optSplitTunnel.checked = cfg.tunnel?.splitTunnel ?? false;
	el.optSplitRoutes.value = cfg.tunnel?.splitRoutes || '';

	view.serverUrl = cfg.server?.url || '';
	view.autoConnect = el.optAutoconnect.checked;
	view.splitTunnel = el.optSplitTunnel.checked;
	view.splitRoutes = el.optSplitRoutes.value;
	renderSplitMode();
	renderRouting();
	renderOverviewHeader();
	updateUI();
});

// API-Key anzeigen/verbergen
$('#toggle-api-key').addEventListener('click', () => {
	const input = el.apiKey;
	input.type = input.type === 'password' ? 'text' : 'password';
});

// Server testen
$('#btn-test-server').addEventListener('click', async () => {
	showServerStatus(t('server.testInProgress'), 'info');

	// Temporär URL setzen
	const url = el.serverUrl.value.trim();
	const key = el.apiKey.value.trim();

	if (!url || !key) {
		showServerStatus(t('server.urlAndKeyRequired'), 'error');
		return;
	}

	const result = await server.test({ url, apiKey: key });
	if (result.success) {
		showServerStatus(t('server.testSuccess'), 'success');
	} else {
		showServerStatus(t('server.testError', { error: result.error }), 'error');
	}
});

// Server speichern
$('#btn-save-server').addEventListener('click', async () => {
	const url = el.serverUrl.value.trim();
	const key = el.apiKey.value.trim();

	if (!url || !key) {
		showServerStatus(t('server.urlAndKeyRequired'), 'error');
		return;
	}

	showServerStatus(t('server.registering'), 'info');

	const result = await server.setup({ url, apiKey: key });
	if (result.success) {
		view.serverUrl = url;
		renderOverviewHeader();
		updateSideSub();
		showServerStatus(t(result.enrolled ? 'server.enrolled' : 'server.registered', { peerId: result.peerId }), 'success');
	} else {
		showServerStatus(t('server.testError', { error: result.error }), 'error');
	}
});

function showServerStatus(message, type) {
	el.serverStatus.hidden = false;
	el.serverStatus.textContent = message;
	el.serverStatus.className = `field-status ${type}`;

	if (type === 'success') {
		setTimeout(() => { el.serverStatus.hidden = true; }, 5000);
	}
}

// ── Settings: Company sign-in ("Mit Firmenkonto anmelden") ──
// GateControl ≥ 1.201.0: for the address in "Server-URL" the app asks the
// server which sign-in methods it offers. Older servers (404) or no answer →
// the card stays hidden. Password and Microsoft sign-in end with a setup code
// that the main process redeems through the normal setup-code path; the page
// never sees the code.
const SIGNIN_LOOKUP_DELAY_MS = 500;
let signinOffer = null; // { url, methods }
let signinLookupUrl = '';
let signinLookupId = 0;
let signinLookupTimer = null;
let signinBusy = null; // null | 'password' | 'browser'

function signinServerUrl() {
	const url = el.serverUrl.value.trim();
	if (!url) return '';
	return /^https?:\/\//i.test(url) ? url : `https://${url}`;
}

function signinHost(url) {
	try { return new URL(url).host; } catch { return url; }
}

/** keep: do not ask again when the address did not change (opening Settings). */
function lookupSignin({ keep = false } = {}) {
	const url = signinServerUrl();
	if (keep && url === signinLookupUrl) return;
	if (signinBusy) return;
	clearTimeout(signinLookupTimer);
	const id = ++signinLookupId;
	signinLookupUrl = url;
	signinOffer = null;
	$('#signin-card').hidden = true;
	if (!url || !signinApi) return;
	signinLookupTimer = setTimeout(async () => {
		let methods = null;
		try { methods = await signinApi.methods(url); } catch { methods = null; }
		if (id !== signinLookupId) return; // the address changed meanwhile
		if (methods && methods.available) {
			signinOffer = { url, methods };
			renderSignin();
		}
	}, keep ? 0 : SIGNIN_LOOKUP_DELAY_MS);
}

function cancelSignin() {
	if (signinBusy === 'browser' && signinApi) signinApi.cancel().catch(() => {});
}

function renderSignin() {
	const card = $('#signin-card');
	if (!signinOffer || policyState.locks?.server) {
		card.hidden = true;
		return;
	}
	const { url, methods } = signinOffer;
	$('#signin-host').textContent = signinHost(url);

	const ms = $('#signin-ms');
	ms.textContent = '';
	methods.microsoft.forEach((m) => {
		const btn = document.createElement('button');
		btn.type = 'button';
		btn.className = 'btn btn-sec';
		btn.dataset.id = String(m.id);
		const label = document.createElement('span');
		label.dataset.i18n = 'ui.signin.microsoft';
		label.textContent = t('ui.signin.microsoft');
		btn.appendChild(label);
		if (m.label) {
			const sub = document.createElement('span');
			sub.className = 'muted';
			sub.textContent = `· ${m.label}`;
			btn.appendChild(sub);
		}
		btn.addEventListener('click', () => signinMicrosoft(m.id));
		ms.appendChild(btn);
	});
	ms.hidden = methods.microsoft.length === 0;

	const pw = methods.password.enabled;
	$('#signin-user-field').hidden = !pw;
	$('#signin-pass-field').hidden = !pw;
	$('#btn-signin').hidden = !pw;
	const hint = $('#signin-hint');
	hint.textContent = methods.password.hint || '';
	hint.hidden = !methods.password.hint;
	$('#signin-totp-field').hidden = true;
	$('#signin-totp').value = '';
	$('#signin-status').hidden = true;
	card.hidden = false;
	setSigninBusy(null);
}

function updateSigninSubmit() {
	const totpOn = !$('#signin-totp-field').hidden;
	const ok = $('#signin-user').value.trim() && $('#signin-pass').value
		&& (!totpOn || /^\d{6}$/.test($('#signin-totp').value.replace(/\s/g, '')));
	$('#btn-signin').disabled = !!signinBusy || !ok;
}

function setSigninBusy(mode) {
	signinBusy = mode;
	$$('#signin-ms .btn').forEach((b) => { b.disabled = !!mode; });
	['#signin-user', '#signin-pass', '#signin-totp'].forEach((sel) => { $(sel).disabled = !!mode; });
	$('#btn-signin-cancel').hidden = mode !== 'browser';
	updateSigninSubmit();
}

function showSigninStatus(message, type) {
	const status = $('#signin-status');
	status.hidden = false;
	status.textContent = message;
	status.className = `field-status ${type}`;
}

function signinDone(result) {
	if (result.success) {
		const url = signinOffer.url;
		el.serverUrl.value = url;
		el.apiKey.value = '';
		view.serverUrl = url;
		renderOverviewHeader();
		updateSideSub();
		$('#signin-pass').value = '';
		$('#signin-totp').value = '';
		$('#signin-totp-field').hidden = true;
		updateSigninSubmit();
		showSigninStatus(t('server.enrolled', { peerId: result.peerId }), 'success');
		return;
	}
	if (result.cancelled) {
		$('#signin-status').hidden = true;
		return;
	}
	if (result.totpRequired) {
		const field = $('#signin-totp-field');
		const first = field.hidden;
		field.hidden = false;
		$('#signin-totp').value = '';
		updateSigninSubmit();
		$('#signin-totp').focus();
		showSigninStatus(result.error, first && result.code === 'totp_required' ? 'info' : 'error');
		return;
	}
	showSigninStatus(result.error || t('server.signin.failedCode', { error: 'unknown' }), 'error');
}

async function signinPassword() {
	if (signinBusy || !signinOffer || $('#btn-signin').disabled) return;
	const totpOn = !$('#signin-totp-field').hidden;
	showSigninStatus(t('ui.signin.running'), 'info');
	setSigninBusy('password');
	let result;
	try {
		result = await signinApi.password({
			url: signinOffer.url,
			username: $('#signin-user').value.trim(),
			password: $('#signin-pass').value,
			totp: totpOn ? $('#signin-totp').value.replace(/\s/g, '') : undefined,
		});
	} catch (err) {
		result = { success: false, error: err.message };
	}
	setSigninBusy(null);
	signinDone(result);
}

async function signinMicrosoft(id) {
	if (signinBusy || !signinOffer) return;
	showSigninStatus(t('ui.signin.browser'), 'info');
	setSigninBusy('browser');
	let result;
	try {
		result = await signinApi.microsoft({ url: signinOffer.url, id });
	} catch (err) {
		result = { success: false, error: err.message };
	}
	setSigninBusy(null);
	signinDone(result);
}

el.serverUrl.addEventListener('input', () => lookupSignin());
$('#btn-signin').addEventListener('click', signinPassword);
$('#btn-signin-cancel').addEventListener('click', cancelSignin);
['#signin-user', '#signin-pass', '#signin-totp'].forEach((sel) => {
	$(sel).addEventListener('input', updateSigninSubmit);
	$(sel).addEventListener('keydown', (e) => { if (e.key === 'Enter') signinPassword(); });
});

// ── Settings: Config Import ──────────────────────────────
$('#btn-import-file').addEventListener('click', async () => {
	const result = await config.importFile();
	if (result.success) {
		showServerStatus(t('server.configImported', { path: result.path }), 'success');
	} else if (result.error) {
		showServerStatus(t('server.importError', { error: result.error }), 'error');
	}
});

// QR-Code Scanner
let qrStream = null;

$('#btn-import-qr').addEventListener('click', async () => {
	const preview = $('#qr-preview');
	const video = $('#qr-video');

	try {
		qrStream = await navigator.mediaDevices.getUserMedia({
			video: { facingMode: 'environment' }
		});

		video.srcObject = qrStream;
		preview.hidden = false;

		// QR-Code scannen mit 60s Timeout
		scanQR();
		setTimeout(() => {
			if (qrStream) {
				stopQRScan();
				showServerStatus(t('server.qrTimeout'), 'error');
			}
		}, 60000);
	} catch (err) {
		showServerStatus(t('server.cameraError', { error: err.message }), 'error');
	}
});

$('#btn-qr-cancel').addEventListener('click', stopQRScan);

function stopQRScan() {
	if (qrStream) {
		qrStream.getTracks().forEach(track => track.stop());
		qrStream = null;
	}
	$('#qr-preview').hidden = true;
}

async function scanQR() {
	const video = $('#qr-video');
	const canvas = $('#qr-canvas');
	const ctx = canvas.getContext('2d');

	const scan = async () => {
		if (!qrStream) return;

		if (video.readyState === video.HAVE_ENOUGH_DATA) {
			canvas.width = video.videoWidth;
			canvas.height = video.videoHeight;
			ctx.drawImage(video, 0, 0);

			const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
			const result = await config.importQR({
				data: Array.from(imageData.data),
				width: canvas.width,
				height: canvas.height,
			});

			// Setup QR ("App einrichten"): core asked the user and redeemed it —
			// stop scanning either way, or the next frame would ask again.
			if (result.enrollment) {
				stopQRScan();
				if (result.success) showServerStatus(t('server.enrolled', { peerId: result.peerId }), 'success');
				else if (!result.cancelled) showServerStatus(result.error, 'error');
				return;
			}

			if (result.success) {
				stopQRScan();
				showServerStatus(t('server.qrSuccess'), 'success');
				return;
			}
		}

		requestAnimationFrame(scan);
	};

	scan();
}

// ── Settings: App Options ────────────────────────────────
el.optAutostart.addEventListener('change', (e) => {
	autostart.set(e.target.checked);
	config.set('app.startWithWindows', e.target.checked);
});

el.optMinimized.addEventListener('change', (e) => {
	config.set('app.startMinimized', e.target.checked);
});

el.optAutoconnect.addEventListener('change', (e) => {
	config.set('tunnel.autoConnect', e.target.checked);
	view.autoConnect = e.target.checked;
	updateUI();
});

el.optCheckInterval.addEventListener('change', (e) => {
	const val = Math.max(5, Math.min(300, parseInt(e.target.value, 10) || 30));
	e.target.value = val;
	config.set('app.checkInterval', val);
});

el.optPollInterval.addEventListener('change', (e) => {
	const val = Math.max(30, Math.min(3600, parseInt(e.target.value, 10) || 300));
	e.target.value = val;
	config.set('app.configPollInterval', val);
});

// ── Theme Switch ────────────────────────────────────────
document.querySelectorAll('.theme-btn').forEach(btn => {
	btn.addEventListener('click', () => {
		const theme = btn.dataset.theme;
		applyTheme(theme);
		config.set('app.theme', theme);
	});
});

// ── Split-Tunneling ─────────────────────────────────────
function renderSplitMode() {
	const on = el.optSplitTunnel.checked;
	$$('.opt[data-split]').forEach(opt => {
		opt.setAttribute('aria-pressed', (opt.dataset.split === 'on') === on ? 'true' : 'false');
	});
	el.splitRoutesSection.hidden = !on;
	applySplitPolicy();
}

function renderRouting() {
	if (!el.routingBtn) return;
	if (view.splitTunnel) {
		const count = (view.splitRoutes || '').split('\n').filter(l => l.trim()).length;
		el.routingBtn.textContent = t('ui.protection.routingSplit', { count });
	} else {
		el.routingBtn.textContent = t('ui.protection.routingFull');
	}
}

$$('.opt[data-split]').forEach(opt => {
	opt.addEventListener('click', () => {
		const want = opt.dataset.split === 'on';
		if (el.optSplitTunnel.checked === want) return;
		el.optSplitTunnel.checked = want;
		el.optSplitTunnel.dispatchEvent(new Event('change'));
	});
});

el.optSplitTunnel.addEventListener('change', async (e) => {
	config.set('tunnel.splitTunnel', e.target.checked);
	view.splitTunnel = e.target.checked;
	renderSplitMode();
	renderRouting();

	// Wenn verbunden: Reconnect anbieten
	if (state.connected) {
		showSplitStatus(e.target.checked
			? t('split.activateOnReconnect')
			: t('split.fullTunnelOnReconnect'), 'info');
		await tunnel.reconnect();
	}
});

$('#btn-save-split').addEventListener('click', async () => {
	const routes = el.optSplitRoutes.value.trim();
	config.set('tunnel.splitRoutes', routes);
	view.splitRoutes = routes;
	renderRouting();

	if (!routes) {
		showSplitStatus(t('split.noRoutes'), 'warn');
		return;
	}

	const count = routes.split('\n').filter(l => l.trim()).length;
	showSplitStatus(t('split.routesSaved', { count }), 'info');

	// Reconnect wenn verbunden
	if (state.connected) {
		await tunnel.reconnect();
	} else {
		showSplitStatus(t('split.routesSavedPending', { count }), 'info');
	}
});

let splitStatusTimer = null;
function showSplitStatus(msg, type) {
	const node = $('#split-status');
	if (!node) return;
	node.hidden = false;
	node.textContent = msg;
	node.className = `inline-status ${type === 'warn' ? 'warn' : 'success'}`;
	clearTimeout(splitStatusTimer);
	splitStatusTimer = setTimeout(() => { node.hidden = true; }, 5000);
}

// ── Logs ─────────────────────────────────────────────────
let logPeriod = 'all';
let logLevel = 'all';

// Entries come parsed from the main process (core utils/log-parse.js);
// GCLogView (log-view.js) formats the time and filters.
const LOG_LEVELS = {
	error: { key: 'ui.logs.levelError', cls: 'c-err' },
	warn: { key: 'ui.logs.levelWarn', cls: 'c-warn' },
	info: { key: 'ui.logs.levelInfo', cls: 'c-info' },
	debug: { key: 'ui.logs.levelDebug', cls: '' },
};
const MAX_LOG_ROWS = 1500;

async function refreshLogs() {
	el.logOutput.textContent = '';
	el.logEmpty.hidden = false;
	el.logEmpty.textContent = t('logs.loading');
	el.logCount.textContent = '';
	view.logLines = GCLogView.toEntries(await logs.get({ period: logPeriod, format: 'entries' }));
	renderLogs();
	const card = $('.log-card');
	if (card) card.scrollTop = 0; // newest on top
}

function renderLogs() {
	if (!el.logOutput || !$('#page-logs').classList.contains('active')) return;
	const locale = window.gatecontrol.i18n.getLocale();
	const rows = GCLogView.filterLogEntries(view.logLines, { level: logLevel, query: el.logSearch.value || '', locale });

	const frag = document.createDocumentFragment();
	for (const r of rows.slice(0, MAX_LOG_ROWS)) {
		const row = document.createElement('div');
		row.className = `log-row${r.level ? ` lvl-${r.level}` : ''}`;
		const time = document.createElement('span');
		time.className = 'log-time';
		time.textContent = GCLogView.formatLogTime(r, locale);
		const full = GCLogView.fullLogTime(r);
		if (full) time.title = full;
		const lvl = document.createElement('span');
		lvl.className = 'log-level';
		if (r.level) {
			const info = LOG_LEVELS[r.level];
			const chip = document.createElement('span');
			chip.className = `chip ${info.cls}`;
			chip.textContent = t(info.key);
			lvl.appendChild(chip);
		}
		const msg = document.createElement('span');
		msg.className = 'log-msg';
		msg.textContent = r.msg;
		row.append(time, lvl, msg);
		frag.appendChild(row);
	}
	el.logOutput.textContent = '';
	el.logOutput.appendChild(frag);

	el.logCount.textContent = t('ui.logs.count', { count: rows.length });
	if (view.logLines.length === 0) {
		el.logEmpty.hidden = false;
		el.logEmpty.textContent = t('logs.empty');
	} else if (rows.length === 0) {
		el.logEmpty.hidden = false;
		el.logEmpty.textContent = t('ui.logs.noMatch');
	} else {
		el.logEmpty.hidden = true;
	}
}

$('#btn-refresh-logs').addEventListener('click', refreshLogs);
el.logSearch.addEventListener('input', renderLogs);

// Log period filter
const logPeriodFilter = $('#log-period-filter');
if (logPeriodFilter) {
	logPeriodFilter.addEventListener('click', (e) => {
		const btn = e.target.closest('[data-period]');
		if (!btn) return;
		logPeriod = btn.dataset.period;
		logPeriodFilter.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === btn));
		refreshLogs();
	});
}

// Log level filter (clientseitig)
const logLevelFilter = $('#log-level-filter');
if (logLevelFilter) {
	logLevelFilter.addEventListener('click', (e) => {
		const btn = e.target.closest('[data-level]');
		if (!btn) return;
		logLevel = btn.dataset.level;
		logLevelFilter.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === btn));
		renderLogs();
	});
}

// Log export
const exportLogsBtn = $('#btn-export-logs');
if (exportLogsBtn) {
	exportLogsBtn.addEventListener('click', async () => {
		// Shows the log file in Explorer (shell:open-external only takes http(s)).
		await logs.show();
	});
}

// ── Helpers ──────────────────────────────────────────────
function formatBytes(bytes) {
	if (!bytes || bytes <= 0) return '0 B';
	const units = ['B', 'KB', 'MB', 'GB', 'TB'];
	const i = Math.floor(Math.log(bytes) / Math.log(1024));
	const val = (bytes / Math.pow(1024, i)).toFixed(i > 0 ? 1 : 0);
	return `${val} ${units[i]}`;
}

function formatSpeed(bytesPerSec) {
	if (bytesPerSec < 1) return '';
	if (bytesPerSec < 1024) return `${Math.round(bytesPerSec)} B/s`;
	if (bytesPerSec < 1048576) return `${(bytesPerSec / 1024).toFixed(1)} KB/s`;
	return `${(bytesPerSec / 1048576).toFixed(1)} MB/s`;
}

function formatDuration(since) {
	if (!since) return '';
	const start = new Date(since).getTime();
	if (!Number.isFinite(start)) return '';
	const secs = Math.max(0, Math.floor((Date.now() - start) / 1000));
	const h = Math.floor(secs / 3600);
	const m = Math.floor(secs / 60) % 60;
	const s = secs % 60;
	return [h, m, s].map(x => String(x).padStart(2, '0')).join(':');
}

function hostOf(url) {
	if (!url || typeof url !== 'string') return '';
	try {
		return new URL(/^[a-z]+:\/\//i.test(url) ? url : `https://${url}`).host;
	} catch {
		return url;
	}
}

function cssVar(name) {
	return getComputedStyle($('#app-root')).getPropertyValue(name).trim();
}

// ── Bandwidth Graph (Canvas) ─────────────────────────────
const BW_HISTORY_LEN = 60; // 60 Datenpunkte (ein Punkt pro Statistik-Update)
const bwHistory = { rx: [], tx: [] };

function pushBandwidthSample(rxSpeed, txSpeed) {
	bwHistory.rx.push(rxSpeed);
	bwHistory.tx.push(txSpeed);
	if (bwHistory.rx.length > BW_HISTORY_LEN) bwHistory.rx.shift();
	if (bwHistory.tx.length > BW_HISTORY_LEN) bwHistory.tx.shift();
}

function resetBandwidthGraph() {
	bwHistory.rx.length = 0;
	bwHistory.tx.length = 0;
}

function redrawBandwidthGraph() {
	const canvas = document.getElementById('bandwidth-canvas');
	if (!canvas || canvas.offsetParent === null) return;

	const ctx = canvas.getContext('2d');
	const dpr = window.devicePixelRatio || 1;
	const w = canvas.clientWidth;
	const h = canvas.clientHeight;
	if (!w || !h) return;

	const newW = Math.round(w * dpr);
	const newH = Math.round(h * dpr);
	if (canvas.width !== newW || canvas.height !== newH) {
		canvas.width = newW;
		canvas.height = newH;
	}
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	ctx.clearRect(0, 0, w, h);

	const allValues = [...bwHistory.rx, ...bwHistory.tx];
	const maxVal = Math.max(...allValues, 1024); // min 1 KB/s scale
	const maxLabel = $('#chart-max');
	if (maxLabel) maxLabel.textContent = formatSpeed(maxVal);

	// Grid lines
	ctx.strokeStyle = cssVar('--line');
	ctx.lineWidth = 1;
	for (let i = 1; i < 4; i++) {
		const y = Math.round((h / 4) * i) + 0.5;
		ctx.beginPath();
		ctx.moveTo(0, y);
		ctx.lineTo(w, y);
		ctx.stroke();
	}

	const step = w / (BW_HISTORY_LEN - 1);
	const yOf = (v) => h - (v / maxVal) * (h - 16);
	const xOf = (len, i) => (BW_HISTORY_LEN - len + i) * step;

	function drawLine(data, color, fill, dashed) {
		if (data.length < 2) return;

		if (fill) {
			ctx.beginPath();
			ctx.moveTo(xOf(data.length, 0), h);
			for (let i = 0; i < data.length; i++) ctx.lineTo(xOf(data.length, i), yOf(data[i]));
			ctx.lineTo(xOf(data.length, data.length - 1), h);
			ctx.closePath();
			ctx.fillStyle = fill;
			ctx.fill();
		}

		ctx.beginPath();
		for (let i = 0; i < data.length; i++) {
			const x = xOf(data.length, i);
			const y = yOf(data[i]);
			i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
		}
		ctx.setLineDash(dashed ? [5, 4] : []);
		ctx.strokeStyle = color;
		ctx.lineWidth = 2;
		ctx.lineJoin = 'round';
		ctx.stroke();
		ctx.setLineDash([]);
	}

	drawLine(bwHistory.rx, cssVar('--acc-t'), cssVar('--acc-bg'), false); // Download
	drawLine(bwHistory.tx, cssVar('--info'), null, true);                 // Upload
}

window.addEventListener('resize', () => redrawBandwidthGraph());

// Stats werden via IPC tunnel.onState gepusht (kein separater Poll nötig)

// ── Auto-Update UI ──────────────────────────────────────
const UPDATE_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"></path></svg>';

function showUpdateBanner(info) {
	pendingUpdate = info;
	updateCardHidden = false;
	updateInstallError = null;
	renderUpdateCard();
}

// Starts the installer (main: re-hash, then VPN down, then start). A failure
// comes back with the reason and stays in the card instead of nothing happening.
async function installUpdateNow() {
	if (updateInstalling) return;
	updateInstalling = true;
	updateInstallError = null;
	renderUpdateCard();
	let result;
	try {
		result = await update.install();
	} catch (err) {
		result = { ok: false, code: 'launch_failed', message: err && err.message };
	}
	const text = window.GCUpdateState.installErrorText(result, t);
	if (!text) return; // the installer runs, the app ends in a moment
	updateInstalling = false;
	updateInstallError = text;
	renderUpdateCard();
}

/** Text under the card / notice title: install state wins over the description. */
function updateStatusText(fallback) {
	if (updateInstalling) return t('update.installStarting');
	return updateInstallError || fallback;
}

function applyUpdatePolicy(policy) {
	updatePolicy = policy || null;
	renderUpdateCard();
}

function requiredText(st) {
	return st.minVersion
		? t('update.requiredDesc', { minVersion: st.minVersion, version: st.version })
		: t('update.requiredDescNoMin', { version: st.version });
}

// Sidebar card (optional: "later" hides it; mandatory: no "later") and the
// persistent "Update erforderlich" notice on the overview (no close button).
function renderUpdateCard() {
	const st = window.GCUpdateState.updateCardState(pendingUpdate, updatePolicy, updateCardHidden);

	const existing = $('#update-banner');
	if (existing) existing.remove();
	if (st.visible) {
		const card = document.createElement('div');
		card.id = 'update-banner';
		card.className = st.mandatory ? 'card update-card mandatory' : 'card update-card';
		card.setAttribute('role', st.mandatory ? 'alert' : 'status');

		const head = document.createElement('div');
		head.className = 'update-card-head';
		head.innerHTML = UPDATE_ICON;
		const title = document.createElement('span');
		title.textContent = st.mandatory ? t('update.required') : t('update.available', { version: st.version });
		head.appendChild(title);
		card.appendChild(head);

		const text = document.createElement('p');
		text.textContent = updateStatusText(`${st.mandatory ? `${requiredText(st)} ${t('update.requiredTunnelHint')}` : t('update.readyToInstall')} ${t('ui.update.confirm')}`);
		if (updateInstallError && !updateInstalling) text.className = 'update-error';
		card.appendChild(text);

		const actions = document.createElement('div');
		actions.className = 'update-card-actions';

		const installBtn = document.createElement('button');
		installBtn.type = 'button';
		installBtn.className = 'btn btn-sec btn-sm';
		installBtn.textContent = t('update.install');
		installBtn.disabled = updateInstalling;
		installBtn.addEventListener('click', () => installUpdateNow());
		actions.appendChild(installBtn);

		if (st.dismissable) {
			const laterBtn = document.createElement('button');
			laterBtn.type = 'button';
			laterBtn.className = 'btn btn-ghost btn-sm';
			laterBtn.textContent = t('update.later');
			laterBtn.addEventListener('click', () => { updateCardHidden = true; renderUpdateCard(); });
			actions.appendChild(laterBtn);
		}

		card.appendChild(actions);
		$('#update-slot').appendChild(card);
	}

	const oldNotice = $('#update-required-banner');
	if (oldNotice) oldNotice.remove();
	if (st.mandatory) {
		const notice = document.createElement('div');
		notice.id = 'update-required-banner';
		notice.className = 'notice notice-err';
		notice.setAttribute('role', 'alert');
		notice.innerHTML = UPDATE_ICON;
		const body = document.createElement('div');
		body.className = 'grow';
		const strong = document.createElement('strong');
		strong.textContent = t('update.required');
		const desc = document.createElement('div');
		desc.className = updateInstallError && !updateInstalling ? 'muted update-error' : 'muted';
		desc.textContent = updateStatusText(`${requiredText(st)} ${t('update.requiredTunnelHint')} ${t('ui.update.confirm')}`);
		body.appendChild(strong);
		body.appendChild(desc);
		notice.appendChild(body);
		const installBtn = document.createElement('button');
		installBtn.type = 'button';
		installBtn.id = 'update-required-install';
		installBtn.className = 'btn btn-sec';
		installBtn.textContent = t('update.install');
		installBtn.disabled = updateInstalling;
		installBtn.addEventListener('click', () => installUpdateNow());
		notice.appendChild(installBtn);
		$('#update-required-slot').appendChild(notice);
	}

	const channel = $('#update-channel');
	if (channel) {
		const ch = updatePolicy && updatePolicy.channel;
		channel.textContent = t(window.GCUpdateState.channelLabelKey(ch));
		channel.classList.toggle('c-warn', ch === 'beta');
	}
}

update.onReady((info) => showUpdateBanner(info));
update.onPolicy((policy) => applyUpdatePolicy(policy));
update.policy().then((policy) => applyUpdatePolicy(policy)).catch(() => {});

// Über → Nach Updates suchen
$('#btn-check-update').addEventListener('click', async () => {
	const btn = $('#btn-check-update');
	const result = $('#update-check-result');
	btn.disabled = true;
	result.textContent = t('ui.settings.checking');
	try {
		const info = await update.check();
		const policy = await update.policy().catch(() => null);
		if (policy) applyUpdatePolicy(policy);
		if (!info && policy && policy.problem) {
			result.textContent = t(`update.installError.${policy.problem}`);
		} else if (info) {
			result.textContent = t('update.available', { version: info.version });
			showUpdateBanner(info);
		} else {
			result.textContent = t('update.noUpdate');
		}
	} catch {
		result.textContent = t('update.noUpdate');
	}
	btn.disabled = false;
});

// Über → Support-Paket senden: main asks for confirmation (native dialog),
// collects the redacted bundle and uploads it; cancelled → no message.
function showSupportStatus(message, type) {
	const st = $('#support-status');
	st.hidden = false;
	st.textContent = message;
	st.className = `field-status ${type}`;
	if (type === 'success') setTimeout(() => { st.hidden = true; }, 5000);
}

$('#support-send').addEventListener('click', async () => {
	const btn = $('#support-send');
	btn.disabled = true;
	$('#support-status').hidden = true;
	try {
		const res = await window.gatecontrol.support.send();
		if (res?.success) showSupportStatus(t('support.success'), 'success');
		else if (!res?.cancelled) showSupportStatus(res?.error || t('support.failed', { error: '' }), 'error');
	} catch (err) {
		showSupportStatus(t('support.failed', { error: err?.message || '' }), 'error');
	}
	btn.disabled = false;
});

// ── Der Server leitet um ────────────────────────────────
/** state.redirectedTo: the address the server sends the app to (from outside: shown as text, never as a link). */
function renderRedirect() {
	const slot = $('#redirect-slot');
	const to = typeof state.redirectedTo === 'string' ? state.redirectedTo : '';
	slot.textContent = '';
	if (!to) return;
	const box = document.createElement('div');
	box.id = 'redirect-banner';
	box.className = 'notice notice-warn';
	box.setAttribute('role', 'status');
	box.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"></path><path d="M12 9v4M12 17h.01"></path></svg>';
	const body = document.createElement('div');
	body.className = 'grow';
	const head = document.createElement('strong');
	head.textContent = t('ui.redirect.title');
	const text = document.createElement('div');
	text.id = 'redirect-text';
	text.className = 'muted';
	text.style.overflowWrap = 'anywhere';
	text.textContent = t('ui.redirect.text', { address: to });
	body.append(head, text);
	const go = document.createElement('button');
	go.type = 'button';
	go.id = 'redirect-settings';
	go.className = 'btn btn-sec';
	go.textContent = t('ui.redirect.open');
	go.addEventListener('click', () => { navigateTo('settings'); selectSettingsTab('conn'); });
	box.append(body, go);
	slot.appendChild(box);
}

// ── Peer-Ablauf-Warnung ─────────────────────────────────
peer.onExpiry((info) => {
	const existing = $('#expiry-banner');
	if (existing) existing.remove();

	const banner = document.createElement('div');
	banner.id = 'expiry-banner';
	banner.setAttribute('role', 'status');

	let msg, kind;
	if (info.daysLeft <= 0) {
		msg = t('peer.expired');
		kind = 'err';
	} else if (info.daysLeft <= 1) {
		msg = t('peer.expiresToday');
		kind = 'err';
	} else {
		msg = t('peer.expiresInDays', { days: info.daysLeft });
		kind = info.daysLeft <= 3 ? 'warn' : 'info';
	}

	banner.className = `notice notice-${kind}`;
	banner.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"></path><path d="M12 9v4M12 17h.01"></path></svg>';
	const text = document.createElement('strong');
	text.className = 'grow';
	text.textContent = msg;
	banner.appendChild(text);

	const close = document.createElement('button');
	close.type = 'button';
	close.className = 'btn btn-ghost btn-icon';
	close.style.cssText = 'width:30px;height:30px';
	close.setAttribute('aria-label', t('update.later'));
	close.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"></path></svg>';
	close.addEventListener('click', () => banner.remove());
	banner.appendChild(close);

	$('#expiry-slot').appendChild(banner);
});
update.check().then((info) => { if (info) showUpdateBanner(info); });

// ── Erreichbare Dienste ─────────────────────────────────
async function loadPermissions() {
	try {
		const perms = await permissions.get();
		if (perms) {
			activePermissions = { ...perms, _loaded: true };
		}
	} catch {}
}

function applyPermissions() {
	const trafficSection = $('#traffic-usage');
	const dnsSection = document.querySelector('.dns-section');

	// Services
	if (activePermissions.services) {
		loadServices();
	} else {
		view.servicesList = [];
		renderServices();
	}

	// Traffic + Bandbreiten-Graph
	if (activePermissions.traffic) {
		loadTraffic();
	} else {
		view.trafficData = null;
		if (trafficSection) trafficSection.hidden = true;
	}

	// DNS-Leak-Test
	if (dnsSection) dnsSection.hidden = !activePermissions.dns;

	updateUI();
}

async function loadServices() {
	const list = await services.list();
	view.servicesList = Array.isArray(list) ? list : [];
	renderServices();
}

function serviceInitial(svc) {
	const name = String(svc.name || svc.domain || '?').trim();
	return (name[0] || '?').toUpperCase();
}

function openService(svc) {
	if (svc.url) shell.openExternal(svc.url);
}

function renderServices() {
	const list = view.servicesList || [];
	const connected = isConnected();

	// Übersicht: Schnellzugriff (max. 4)
	const section = $('#services-section');
	const quick = $('#services-list');
	if (section && quick) {
		section.hidden = list.length === 0;
		quick.textContent = '';
		list.slice(0, 4).forEach((svc) => {
			const tile = document.createElement('button');
			tile.type = 'button';
			tile.className = 'service-tile service-item';
			tile.disabled = !connected;
			tile.title = svc.url || '';
			tile.addEventListener('click', () => openService(svc));

			const initial = document.createElement('span');
			initial.className = 'service-initial';
			initial.textContent = serviceInitial(svc);

			const text = document.createElement('span');
			text.className = 'service-text';
			const name = document.createElement('span');
			name.className = 'service-name';
			name.textContent = svc.name;
			const domain = document.createElement('span');
			domain.className = 'service-domain';
			domain.textContent = svc.domain;
			text.append(name, domain);

			tile.append(initial, text);
			quick.appendChild(tile);
		});
	}

	// Dienste-Seite
	const grid = $('#services-page-list');
	if (grid) {
		grid.textContent = '';
		list.forEach((svc) => {
			const card = document.createElement('div');
			card.className = 'card service-card';

			const head = document.createElement('div');
			head.className = 'service-card-head';
			const initial = document.createElement('span');
			initial.className = 'service-initial';
			initial.textContent = serviceInitial(svc);
			const text = document.createElement('div');
			text.className = 'service-text grow';
			const name = document.createElement('div');
			name.className = 'service-name';
			name.textContent = svc.name;
			const domain = document.createElement('div');
			domain.className = 'service-domain';
			domain.textContent = svc.domain;
			text.append(name, domain);
			head.append(initial, text);

			const foot = document.createElement('div');
			foot.className = 'service-card-foot';
			if (svc.hasAuth) {
				const badge = document.createElement('span');
				badge.className = 'chip c-info service-auth';
				badge.textContent = t('ui.services.auth');
				foot.appendChild(badge);
			}
			const spacer = document.createElement('span');
			spacer.className = 'grow';
			foot.appendChild(spacer);
			const open = document.createElement('button');
			open.type = 'button';
			open.className = 'btn btn-sec btn-sm';
			open.disabled = !connected;
			open.textContent = t('ui.services.open');
			open.insertAdjacentHTML('beforeend', '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path></svg>');
			open.addEventListener('click', () => openService(svc));
			foot.appendChild(open);

			card.append(head, foot);
			grid.appendChild(card);
		});
	}

	const offline = $('#services-offline');
	if (offline) offline.hidden = connected;
	const empty = $('#services-empty');
	if (empty) empty.hidden = list.length > 0 || !connected;

	const count = $('#services-count');
	if (count) {
		count.hidden = list.length === 0;
		count.textContent = String(list.length);
	}
}

// Permissions, Dienste und Traffic laden wenn verbunden
tunnel.onState(async (s) => {
	if (s.connected || s.status === 'connected') {
		if (!activePermissions._loaded) {
			await loadPermissions();
			applyPermissions();
		}
	} else {
		activePermissions._loaded = false;
	}
});

// ── Traffic-Verbrauch ───────────────────────────────────
async function loadTraffic() {
	const data = await traffic.stats();
	if (!data) return;
	view.trafficData = data;
	renderTraffic();
}

function renderTraffic() {
	const section = $('#traffic-usage');
	const data = view.trafficData;
	if (!section) return;
	if (!data) { section.hidden = true; return; }
	section.hidden = false;

	const p = data[view.usagePeriod] || {};
	const rx = p.rx || 0;
	const tx = p.tx || 0;
	const total = rx + tx;
	$('#usage-total').textContent = formatBytes(total);
	$('#usage-rx').textContent = formatBytes(rx);
	$('#usage-tx').textContent = formatBytes(tx);
	const rxPct = total > 0 ? Math.round((rx / total) * 100) : 0;
	$('#usage-bar-rx').style.width = `${rxPct}%`;
	$('#usage-bar-tx').style.width = `${total > 0 ? 100 - rxPct : 0}%`;

	$$('#usage-period [data-usage]').forEach(b => {
		const on = b.dataset.usage === view.usagePeriod;
		b.classList.toggle('on', on);
		b.setAttribute('aria-selected', on ? 'true' : 'false');
	});
}

$('#usage-period').addEventListener('click', (e) => {
	const btn = e.target.closest('[data-usage]');
	if (!btn) return;
	view.usagePeriod = btn.dataset.usage;
	renderTraffic();
});

// ── DNS-Leak-Test ───────────────────────────────────────
const dnsBtn = $('#dns-test-btn');
const dnsResult = $('#dns-result');

function renderDns() {
	const label = $('#dns-test-label');
	const text = $('#dns-text');
	if (!label || !text) return;
	const s = view.dnsState;
	label.textContent = s === 'busy' ? t('dns.testing') : t('ui.protection.dnsRun');
	dnsResult.className = `dns-result ${s}`;
	text.textContent = '';
	const servers = (view.dnsServers || []).join(', ');
	if (s === 'pass' || s === 'fail') {
		const title = document.createElement('strong');
		title.textContent = t(s === 'pass' ? 'dns.noLeak' : 'dns.leak');
		text.appendChild(title);
		text.appendChild(document.createTextNode(' · ' + t(s === 'pass' ? 'dns.noLeakDetail' : 'dns.leakDetail', { servers })));
	} else if (s === 'error') {
		dnsResult.className = 'dns-result fail';
		text.textContent = t('dns.testFailed');
	} else if (s === 'busy') {
		text.textContent = t('dns.testing');
	} else {
		text.textContent = t('ui.protection.dnsIdle');
	}
}

if (dnsBtn) {
	dnsBtn.addEventListener('click', async () => {
		dnsBtn.disabled = true;
		view.dnsState = 'busy';
		renderDns();

		try {
			const result = await dns.leakTest();
			view.dnsServers = result.dnsServers || [];
			view.dnsState = result.passed ? 'pass' : 'fail';
		} catch {
			view.dnsState = 'error';
		}

		dnsBtn.disabled = false;
		renderDns();
	});
}

renderDns();
renderRouting();
renderServices();
renderOverviewHeader();

// ══════════════════════════════════════════════════════════
//  CLIENT-RICHTLINIE (vom Server, "Vom Administrator festgelegt")
// ══════════════════════════════════════════════════════════
/** Disable a control and show/remove the "set by your administrator" hint. */
function setPolicyLock(control, locked, hintHost, hintKey = 'policy.lockedHint') {
	if (control) {
		control.disabled = !!locked;
		control.classList.toggle('policy-locked', !!locked);
	}
	if (!hintHost) return;
	let hint = hintHost.querySelector(':scope > .policy-hint');
	if (locked) {
		if (!hint) {
			hint = document.createElement('div');
			hint.className = 'policy-hint';
			hintHost.appendChild(hint);
		}
		hint.textContent = t(hintKey);
	} else if (hint) {
		hint.remove();
	}
}

const rowOf = (node) => node?.closest('.set-row')?.querySelector('.grow') || node?.closest('.field');

function applySplitPolicy() {
	const p = policyState.policy || {};
	const modes = policyState.splitModes || ['off', 'include'];
	const frozen = !!(p.lockSettings || p.splitTunnelLocked);
	const offBtn = $('.opt[data-split="off"]');
	const onBtn = $('.opt[data-split="on"]');
	if (!offBtn || !onBtn) return;
	setPolicyLock(offBtn, frozen || !modes.includes('off'), null);
	setPolicyLock(onBtn, frozen || !modes.includes('include'), null);
	const card = offBtn.closest('.set-card');
	setPolicyLock(null, frozen || modes.length < 2, card, p.splitTunnelLocked ? 'policy.splitModeLocked' : 'policy.lockedHint');
	const routesLocked = !!policyState.locks.splitRoutes;
	el.optSplitRoutes.disabled = routesLocked;
	$('#btn-save-split').disabled = routesLocked;
}

// The portable app has no autostart: the switch is off and says why.
let autostartAvailable = true;
autostart.state().then((r) => {
	if (!r || r.available !== false) return;
	autostartAvailable = false;
	el.optAutostart.checked = false;
	applyPolicyUi();
}).catch(() => {});

function applyPolicyUi() {
	const l = policyState.locks || {};
	const p = policyState.policy || {};
	setPolicyLock(el.killswitchToggle, l.killSwitch, rowOf(el.killswitchToggle), p.killSwitch === 'required' ? 'policy.killSwitchRequired' : 'policy.lockedHint');
	setPolicyLock(el.killswitchQuick, l.killSwitch, null);
	el.killswitchQuick.closest('label')?.setAttribute('title', l.killSwitch ? t('policy.lockedHint') : '');
	setPolicyLock(el.rdpAllowToggle, l.settings, rowOf(el.rdpAllowToggle));
	setPolicyLock(el.optAutostart, l.autostart || !autostartAvailable, rowOf(el.optAutostart), !autostartAvailable ? 'ui.settings.autostartPortable' : p.autostart === 'forbidden' ? 'policy.autostartForbidden' : 'policy.lockedHint');
	setPolicyLock(el.optAutoconnect, l.autoConnect, rowOf(el.optAutoconnect));
	setPolicyLock(el.optMinimized, l.settings, rowOf(el.optMinimized));
	setPolicyLock(el.optCheckInterval, l.settings, rowOf(el.optCheckInterval));
	setPolicyLock(el.optPollInterval, l.settings, rowOf(el.optPollInterval));

	// Server change / config import (re-setup)
	const serverCard = el.serverUrl?.closest('section');
	const importCard = $('#btn-import-file')?.closest('section');
	if (serverCard) serverCard.hidden = !!l.server;
	if (importCard) importCard.hidden = !!l.server;
	if (l.server) cancelSignin();
	$('#signin-card').hidden = !!l.server || !signinOffer;
	const serverHint = $('#policy-server-hint');
	if (serverHint) {
		serverHint.hidden = !l.server;
		serverHint.textContent = t('policy.serverLocked');
	}

	const banner = $('#policy-banner');
	if (banner) {
		banner.hidden = !policyState.managed;
		banner.textContent = t('policy.managedBanner');
	}
	applySplitPolicy();
}

/** Policy changed in main: re-read the (possibly forced) settings and lock the UI. */
async function onPolicyState(st) {
	if (!st) return;
	policyState = st;
	try {
		const cfg = await config.getAll();
		if (cfg) {
			el.optAutostart.checked = autostartAvailable && (cfg.app?.startWithWindows ?? true);
			el.optAutoconnect.checked = cfg.tunnel?.autoConnect ?? true;
			view.autoConnect = el.optAutoconnect.checked;
			el.optSplitTunnel.checked = cfg.tunnel?.splitTunnel ?? false;
			view.splitTunnel = el.optSplitTunnel.checked;
			state = { ...state, killSwitch: cfg.tunnel?.killSwitch ?? state.killSwitch };
		}
	} catch { /* keep the current view */ }
	renderSplitMode();
	renderRouting();
	updateUI();
	applyPolicyUi();
}

// ══════════════════════════════════════════════════════════
//  NOTIFICATIONS ("Mitteilungen" + Settings → Benachrichtigungen)
//  Data: window.gatecontrol.notify (core NotificationCenter in main).
//  View logic without DOM access: notify-state.js (window.GCNotifyState).
// ══════════════════════════════════════════════════════════
const NS = window.GCNotifyState;

/** Element with class and text (textContent only — server text is never HTML). */
function nh(tag, cls, text) {
	const node = document.createElement(tag);
	if (cls) node.className = cls;
	if (text !== undefined && text !== null) node.textContent = text;
	return node;
}

/** Short status line under the inbox detail (Community has no toasts). */
let inboxStatusTimer = null;
function showInboxStatus(message, type) {
	const st = $('#inbox-status');
	if (!st) return;
	st.hidden = false;
	st.textContent = message;
	st.className = `field-status ${type}`;
	clearTimeout(inboxStatusTimer);
	inboxStatusTimer = setTimeout(() => { st.hidden = true; }, 6000);
}

function factCard(label, value) {
	const card = nh('div', 'card fact-card');
	card.appendChild(nh('div', 'lbl', label));
	card.appendChild(nh('div', 'fact-val', value));
	return card;
}
const inbox = {
	items: [],
	topics: [],
	unread: 0,
	filter: { read: 'all', source: '' }, // see loadInboxFilter()
	selectedId: null,
	error: false,
	loaded: false,
	status: null,
	prefs: null,
};

function notifyAvailable() {
	return !!(notifyApi && NS);
}

/** Nav badge + count line (unread from list() or status()). */
function renderInboxBadge() {
	const badge = $('#inbox-badge');
	if (!badge) return;
	const text = NS ? NS.badgeText(inbox.unread) : '';
	badge.textContent = text;
	badge.hidden = !text;
	if (text) badge.setAttribute('aria-label', t('ui.inbox.badge', { count: inbox.unread }));
	const countEl = $('#inbox-count');
	if (countEl) countEl.textContent = inbox.unread > 0 ? t('ui.inbox.unreadCount', { count: inbox.unread }) : '';
}

async function loadInbox({ refresh = false } = {}) {
	if (!notifyAvailable()) return;
	try {
		const res = await notifyApi.list({ filter: 'all', limit: 100, refresh });
		inbox.items = Array.isArray(res?.items) ? res.items : [];
		inbox.topics = Array.isArray(res?.topics) ? res.topics : inbox.topics;
		inbox.unread = Number(res?.unread) || 0;
		inbox.error = false;
	} catch {
		inbox.error = true;
	}
	inbox.loaded = true;
	renderInbox();
}

async function loadNotifyStatus() {
	if (!notifyAvailable()) return;
	try {
		const [status, prefs] = await Promise.all([notifyApi.status(), notifyApi.getPrefs()]);
		inbox.status = status || null;
		inbox.prefs = prefs || null;
		if (Array.isArray(prefs?.topics) && prefs.topics.length) inbox.topics = prefs.topics;
		if (status && Number.isFinite(status.unread)) inbox.unread = status.unread;
	} catch { /* keep the last known state */ }
	renderInboxBadge();
	renderNotifySettings();
	if (currentPage === 'inbox') renderInbox();
}

// Filter of the list (read state × source), kept for this app session.
const INBOX_FILTER_KEY = 'gc.inbox.filter';

function loadInboxFilter() {
	try { return NS.normalizeFilter(JSON.parse(window.sessionStorage.getItem(INBOX_FILTER_KEY) || 'null')); } catch { return NS.normalizeFilter(null); }
}

function setInboxFilter(next) {
	inbox.filter = NS.normalizeFilter({ ...inbox.filter, ...next });
	try { window.sessionStorage.setItem(INBOX_FILTER_KEY, JSON.stringify(inbox.filter)); } catch { /* not kept */ }
	renderInbox();
}

const inboxLocale = () => ({ locale: window.gatecontrol.i18n.getLocale() });

/** Source badge: the plugin's icon, else its initial (text only). */
function inboxBadge(badge, cls) {
	const box = nh('span', cls);
	if (badge.paths) {
		const NSVG = 'http://www.w3.org/2000/svg';
		const svg = document.createElementNS(NSVG, 'svg');
		for (const [k, v] of [['viewBox', '0 0 24 24'], ['width', '17'], ['height', '17'], ['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '1.8'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round'], ['aria-hidden', 'true']]) svg.setAttribute(k, v);
		for (const d of badge.paths) {
			const p = document.createElementNS(NSVG, 'path');
			p.setAttribute('d', d);
			svg.appendChild(p);
		}
		box.appendChild(svg);
	} else {
		box.appendChild(nh('span', 'inbox-ini', badge.initial));
	}
	return box;
}

function renderInboxFilters() {
	const seg = $('#inbox-read-seg');
	if (seg) {
		for (const btn of seg.querySelectorAll('button')) {
			const on = btn.dataset.read === inbox.filter.read;
			btn.classList.toggle('on', on);
			btn.setAttribute('aria-selected', on ? 'true' : 'false');
		}
	}
	const sel = $('#inbox-source');
	if (!sel) return;
	sel.textContent = '';
	for (const opt of NS.sourceOptions(inbox.items, inbox.topics, inbox.filter.source, t)) {
		const o = nh('option', null, NS.optionText(opt, t));
		o.value = opt.value;
		sel.appendChild(o);
	}
	sel.value = inbox.filter.source;
	sel.title = sel.selectedOptions[0] ? sel.selectedOptions[0].textContent.trim() : '';
}

function createInboxRow(entry, tabbable) {
	const v = NS.rowView(entry, inbox.topics, t);
	const selected = entry.id === inbox.selectedId;
	const row = nh('button', `inbox-row${selected ? ' sel' : ''}${v.unread ? ' unread' : ''}`);
	row.type = 'button';
	row.setAttribute('role', 'option');
	row.setAttribute('aria-selected', selected ? 'true' : 'false');
	row.tabIndex = tabbable ? 0 : -1;
	row.dataset.id = String(entry.id);
	row.setAttribute('aria-label', [v.unread ? t('ui.inbox.unreadMark') : '', v.priority ? v.priority.label : '', v.label, v.title, v.preview, v.time].filter(Boolean).join(', '));
	row.addEventListener('click', () => selectInboxEntry(entry.id));

	const tone = entry.priority === 'critical' ? ' crit' : entry.priority === 'high' ? ' high' : '';
	const icon = inboxBadge(v.badge, `inbox-ico${tone}`);
	if (v.labelTitle) icon.title = v.labelTitle;
	icon.appendChild(nh('span', 'inbox-udot'));
	row.appendChild(icon);

	const text = nh('span', 'inbox-row-text');
	const top = nh('span', 'inbox-row-top');
	const src = nh('span', 'inbox-row-src');
	if (v.priority) {
		src.appendChild(nh('span', `prio-${entry.priority}`, v.priority.label));
		src.appendChild(document.createTextNode(' · '));
	}
	src.appendChild(document.createTextNode(v.label));
	top.appendChild(src);
	if (v.time) top.appendChild(nh('span', 'inbox-row-time', v.time));
	text.appendChild(top);
	text.appendChild(nh('span', 'inbox-row-title', v.title));
	if (v.preview) text.appendChild(nh('span', 'inbox-row-body', v.preview));
	row.appendChild(text);
	return row;
}

function renderInbox() {
	if (!notifyAvailable()) return;
	renderInboxBadge();
	renderInboxFilters();

	const shown = NS.filterItems(inbox.items, inbox.filter);
	if (inbox.selectedId !== null && !inbox.items.some((e) => e.id === inbox.selectedId)) inbox.selectedId = null;

	const list = $('#inbox-list');
	const hadFocus = list.contains(document.activeElement);
	list.textContent = '';
	const focusId = shown.some((e) => e.id === inbox.selectedId) ? inbox.selectedId : shown[0]?.id;
	NS.groupByDay(shown, t, inboxLocale()).forEach((g, i) => {
		const group = nh('div', 'inbox-day');
		group.setAttribute('role', 'group');
		const head = nh('div', 'inbox-day-label', g.label);
		head.id = `inbox-day-${i}`;
		group.setAttribute('aria-labelledby', head.id);
		group.appendChild(head);
		g.items.forEach((entry) => group.appendChild(createInboxRow(entry, entry.id === focusId)));
		list.appendChild(group);
	});
	if (hadFocus) list.querySelector('.inbox-row[tabindex="0"]')?.focus();

	const empty = inbox.loaded ? NS.emptyState({
		status: inbox.status, prefs: inbox.prefs, total: inbox.items.length, shown: shown.length,
		filter: inbox.filter, error: inbox.error,
	}) : null;
	$('#inbox-empty').hidden = !empty;
	list.hidden = !!empty;
	if (empty) {
		$('#inbox-empty-title').textContent = t(`ui.inbox.${empty}.title`);
		const hint = empty === 'unsupported' ? t(`push.reason.${inbox.status?.reason || 'unsupported'}`) : t(`ui.inbox.${empty}.hint`);
		$('#inbox-empty-hint').textContent = hint;
		const action = $('#inbox-empty-action');
		action.hidden = !(empty === 'off' || empty === 'error' || empty === 'filtered');
		action.textContent = empty === 'filtered' ? t('ui.inbox.resetFilter') : t(`ui.inbox.${empty}.action`);
		action.dataset.kind = empty;
	}

	const hintKey = inbox.items.length ? NS.listHint(inbox.status) : null;
	const hintEl = $('#inbox-hint');
	hintEl.hidden = !hintKey;
	if (hintKey) hintEl.textContent = t(hintKey);

	$('#inbox-read-all').disabled = inbox.unread === 0;
	renderInboxDetail();
}

function renderInboxDetail() {
	const detail = $('#inbox-detail');
	detail.textContent = '';
	const entry = inbox.items.find((e) => e.id === inbox.selectedId);
	$('#inbox-detail-empty').hidden = !!entry || inbox.items.length === 0;
	if (!entry) return;

	// Quelle › Thema (+ priority when it matters)
	const crumb = NS.breadcrumb(entry, inbox.topics, t);
	const head = nh('div', 'inbox-crumb');
	head.appendChild(inboxBadge(crumb.badge, 'inbox-ico sm'));
	const path = nh('span', 'inbox-crumb-text');
	path.appendChild(nh('b', null, crumb.source));
	if (crumb.topic) {
		path.appendChild(nh('span', 'inbox-crumb-sep', '›'));
		path.appendChild(nh('span', null, crumb.topic));
	}
	path.title = [crumb.source, crumb.topic].filter(Boolean).join(' › ');
	head.appendChild(path);
	const pill = NS.priorityPill(entry.priority, t);
	if (pill) head.appendChild(nh('span', `chip ${pill.cls}`, pill.label));
	detail.appendChild(head);

	detail.appendChild(nh('h2', 'disp inbox-detail-title', entry.title || '—'));
	const when = NS.receivedLine(entry, t, inboxLocale());
	if (when) detail.appendChild(nh('p', 'inbox-when', when));
	if (entry.body) detail.appendChild(nh('p', 'inbox-body', entry.body));

	const facts = NS.entryFacts(entry);
	if (facts.length) {
		const grid = nh('div', 'fact-grid');
		facts.forEach((f) => grid.appendChild(factCard(f.label, f.value)));
		detail.appendChild(grid);
	}

	// Schule message: open the timetable on its child / day (or the message) here in the app.
	const schoolCtx = window.GCSchoolState && shownPages().includes('schule') ? window.GCSchoolState.entryContext(entry) : null;
	if (schoolCtx) {
		const row = nh('div', 'inbox-actions');
		const btn = nh('button', 'btn btn-pri', t('school.inboxOpen'));
		btn.type = 'button';
		btn.addEventListener('click', () => openSchool(schoolCtx));
		row.appendChild(btn);
		detail.appendChild(row);
	}
	// Vault message (a shared vault, emergency access): open the page there.
	const vaultCtx = window.GCVaultState && shownPages().includes('vault') ? window.GCVaultState.entryContext(entry) : null;
	if (vaultCtx) {
		const row = nh('div', 'inbox-actions');
		const btn = nh('button', 'btn btn-pri', t('vault.inboxOpen'));
		btn.type = 'button';
		btn.addEventListener('click', () => openVault(vaultCtx));
		row.appendChild(btn);
		detail.appendChild(row);
	}
	const acts = NS.actionButtons(entry);
	if (acts.buttons.length) {
		const row = nh('div', 'inbox-actions');
		acts.buttons.forEach((a) => {
			const btn = nh('button', `btn ${a.cls}`, a.label);
			btn.type = 'button';
			btn.dataset.action = a.id;
			if (a.chosen) btn.setAttribute('aria-pressed', 'true');
			btn.addEventListener('click', async () => {
				btn.disabled = true;
				const res = await notifyApi.action(entry.id, a.id).catch((err) => ({ ok: false, error: err?.message }));
				btn.disabled = false;
				// The local action happened; a failed confirmation is retried by main.
				if (!res?.ok && res?.error && !['not_found', 'unknown_action'].includes(res.error)) {
					showInboxStatus(t('ui.inbox.readFailed'), 'info');
				} else if (!res?.ok) {
					showInboxStatus(t('ui.inbox.actionFailed', { error: res?.error || '?' }), 'error');
				}
				loadInbox();
			});
			row.appendChild(btn);
		});
		detail.appendChild(row);
		if (acts.answered) detail.appendChild(nh('p', 'inbox-answered', t('ui.inbox.answered', { label: acts.answered })));
	}
}

/** Show one entry and mark it read (here and on the user's other devices). */
function selectInboxEntry(id) {
	inbox.selectedId = id;
	const entry = inbox.items.find((e) => e.id === id);
	renderInbox();
	if (entry && entry.state === 'delivered') {
		entry.state = 'read';
		inbox.unread = Math.max(0, inbox.unread - 1);
		renderInbox();
		notifyApi.read([id]).then((res) => {
			if (res && Number.isFinite(res.unread)) inbox.unread = res.unread;
			renderInboxBadge();
		}).catch(() => {});
	}
}

/** ↑ / ↓ / Pos1 / Ende in the list: the next entry is shown (and focused). */
function onInboxListKey(e) {
	if (e.altKey || e.ctrlKey || e.metaKey) return;
	const ids = NS.filterItems(inbox.items, inbox.filter).map((x) => x.id);
	const current = Number(document.activeElement?.closest?.('.inbox-row')?.dataset.id) || inbox.selectedId;
	const next = NS.stepSelection(ids, current, e.key);
	if (next === null) return;
	e.preventDefault();
	if (next !== inbox.selectedId) selectInboxEntry(next);
	const row = $(`#inbox-list .inbox-row[data-id="${next}"]`);
	if (row) { row.focus(); row.scrollIntoView({ block: 'nearest' }); }
}

/** Pages that exist right now (Chats / Schule / GateDrop / Vault only while the server offers them). */
function shownPages() {
	const pages = ['status', 'services', 'inbox', 'logs', 'settings'];
	if (chatView && !$('#nav-chats').hidden) pages.push('chats');
	if (schoolView && !$('#nav-schule').hidden) pages.push('schule');
	if (gatedropView && !$('#nav-gatedrop').hidden) pages.push('gatedrop');
	if (vaultView && !$('#nav-vault').hidden) pages.push('vault');
	return pages;
}

/** Vault on a push target (emergency access, a shared vault), e.g. from a toast click. */
function openVault(context) {
	if (!vaultView) return;
	navigateTo('vault');
	vaultView.open(context || null);
}

/** GateDrop on a push target (Empfangen / Links, a send), e.g. from a toast click. */
function openGateDrop(context) {
	if (!gatedropView) return;
	gatedropView.open(context || null);
	navigateTo('gatedrop');
}

/** Schule on a push target (child, day or message), e.g. from a toast click. */
function openSchool(context) {
	if (!schoolView) return;
	schoolView.open(context || null);
	navigateTo('schule');
}

function openInbox(id = null) {
	if (Number.isSafeInteger(id)) {
		inbox.selectedId = id;
		// the entry must be in the list: back to all when the filter hides it
		const entry = inbox.items.find((e) => e.id === id);
		if (!entry || !NS.filterItems([entry], inbox.filter).length) setInboxFilter({ read: 'all', source: '' });
	}
	navigateTo('inbox');
}

if (notifyAvailable()) {
	inbox.filter = loadInboxFilter();
	$('#inbox-read-all').addEventListener('click', async () => {
		inbox.items.forEach((e) => { if (e.state === 'delivered') e.state = 'read'; });
		inbox.unread = 0;
		renderInbox();
		const res = await notifyApi.read('all').catch(() => null);
		if (res && res.ok === false) showInboxStatus(t('ui.inbox.readFailed'), 'info');
		loadInbox();
	});

	for (const btn of document.querySelectorAll('#inbox-read-seg button')) btn.addEventListener('click', () => setInboxFilter({ read: btn.dataset.read }));
	$('#inbox-source').addEventListener('change', (e) => setInboxFilter({ source: e.currentTarget.value }));
	$('#inbox-list').addEventListener('keydown', onInboxListKey);

	$('#inbox-empty-action').addEventListener('click', (e) => {
		const kind = e.currentTarget.dataset.kind;
		if (kind === 'off') { navigateTo('settings'); selectSettingsTab('notify'); }
		else if (kind === 'filtered') setInboxFilter({ read: 'all', source: '' });
		else loadInbox({ refresh: true });
	});

	notifyApi.onNew((entry) => {
		// A toast click selects the entry through onNavigate; a new message
		// only refreshes the list.
		if (entry && entry.state === 'delivered' && !entry.updated) inbox.unread += 1;
		loadInbox();
	});
	notifyApi.onUpdate((upd) => {
		if (upd && Number.isFinite(upd.unread)) inbox.unread = upd.unread;
		loadInbox();
	});
	notifyApi.onStatus((status) => {
		inbox.status = status || null;
		if (status && Number.isFinite(status.unread)) inbox.unread = status.unread;
		renderInboxBadge();
		renderNotifySettings();
		if (currentPage === 'inbox') renderInbox();
	});
	// Windows refused the notification (switched off for the app, or the app runs as another Windows user): shown here
	// instead. Looks like the short messages of the vault page.
	let refusedTimer = null;
	notifyApi.onFallback?.((n) => {
		if (!n || !n.title) return;
		let box = $('#notify-fallback');
		if (!box) {
			box = document.createElement('div');
			box.id = 'notify-fallback';
			box.className = 'vt-toast';
			box.setAttribute('role', 'status');
			$('.gc').appendChild(box);
		}
		box.textContent = n.body ? `${n.title} – ${n.body}` : n.title;
		box.hidden = false;
		clearTimeout(refusedTimer);
		refusedTimer = setTimeout(() => { box.hidden = true; }, 8000);
	});
	notifyApi.onNavigate((evt) => {
		const target = NS.navigateTarget(evt, shownPages());
		if (target.page === 'inbox') {
			openInbox(target.id);
			loadInbox();
		} else if (target.page === 'schule') {
			openSchool(target.context);
		} else if (target.page === 'gatedrop') {
			openGateDrop(target.context);
		} else if (target.page === 'vault') {
			openVault(target.context);
		} else {
			navigateTo(target.page);
		}
	});

	loadInbox();
	loadNotifyStatus();
} else {
	$('#nav-inbox')?.setAttribute('hidden', '');
	$('.set-tab[data-tab="notify"]')?.setAttribute('hidden', '');
}

// ── Settings → Benachrichtigungen ───────────────────────
const notifyEl = {
	enabled: $('#notify-enabled'),
	direct: $('#notify-direct'),
	toasts: $('#notify-toasts'),
	critical: $('#notify-critical'),
};

function renderNotifySettings() {
	if (!notifyAvailable()) return;
	const prefs = inbox.prefs || {};
	const on = prefs.enabled !== false;
	notifyEl.enabled.checked = on;
	notifyEl.direct.checked = prefs.direct !== false;
	notifyEl.toasts.checked = prefs.toasts !== false;
	notifyEl.critical.checked = prefs.criticalBypass !== false;
	[notifyEl.direct, notifyEl.toasts, notifyEl.critical].forEach((sw) => { if (sw) sw.disabled = !on; });

	// Topics on this PC
	const host = $('#notify-topics');
	host.textContent = '';
	const rows = NS.topicRows(inbox.topics, prefs.mutedTopics);
	rows.forEach((row) => {
		const line = nh('div', 'set-row compact');
		line.appendChild(nh('div', 'grow set-row-title', row.label));
		const sw = nh('label', 'switch');
		const input = nh('input');
		input.type = 'checkbox';
		input.setAttribute('aria-label', row.label);
		input.dataset.topic = row.id;
		input.checked = row.on;
		input.disabled = !on;
		input.addEventListener('change', () => {
			saveNotifyPrefs({ mutedTopics: NS.toggleTopic((inbox.prefs || {}).mutedTopics, row.id, input.checked) });
		});
		sw.appendChild(input);
		sw.appendChild(nh('span', 'slider'));
		line.appendChild(sw);
		host.appendChild(line);
	});
	$('#notify-topics-empty').hidden = rows.length > 0;

	// Status card
	const view = NS.statusView(inbox.status);
	const stateEl = $('#notify-state');
	stateEl.className = `notify-state ${view.tone}`;
	$('#notify-state-label').textContent = t(view.stateKey);
	const reason = $('#notify-reason');
	reason.hidden = !view.reasonKey;
	if (view.reasonKey) reason.textContent = t(view.reasonKey);
	$('#notify-server').textContent = view.server || hostOf(view.serverUrl) || '—';
	$('#notify-via').textContent = view.viaKey ? t(view.viaKey) : '—';
	$('#notify-since').textContent = view.since ? t('ui.notify.sinceValue', { time: view.since }) : '—';
	$('#notify-test').disabled = !on || inbox.status?.state !== 'connected';

	const dndBtn = $('#notify-dnd-btn');
	$('#notify-dnd-text').textContent = view.dnd ? t('push.dndUntil', { time: view.dnd }) : '';
	dndBtn.textContent = view.dnd ? t('push.tray.dndOff') : t('push.tray.dnd1h');
	dndBtn.dataset.active = view.dnd ? '1' : '';
	$('#notify-dnd').hidden = !on;

	// Kill-switch note
	const note = NS.killSwitchNote(inbox.status);
	const noteEl = $('#notify-ks-note');
	noteEl.hidden = !note;
	if (note) {
		noteEl.className = `notice ${note.tone === 'warn' ? 'notice-warn notify-note' : 'notice-ok'}`;
		noteEl.textContent = t(note.key);
	}

	renderNotifyQuiet();
}

function renderNotifyQuiet() {
	const btn = $('#notify-quiet-portal');
	if (!btn) return;
	const available = !!currentPortalUrl;
	btn.disabled = !available;
	$('#notify-quiet-hint').hidden = available;

	// The person's quiet hours as the server reports them (read-only).
	const view = NS.quietView(inbox.status);
	const valueEl = $('#notify-quiet-value');
	const detailEl = $('#notify-quiet-detail');
	valueEl.hidden = !view;
	valueEl.textContent = view ? t(view.key, view.params || undefined) : '';
	detailEl.hidden = !view || !view.detailKey;
	detailEl.textContent = view && view.detailKey ? t(view.detailKey) : '';
}

// Settings tab opened: ask the server for the current quiet hours (they may
// have changed in the portal since the stream connected), then repaint.
async function refreshNotifyQuiet() {
	if (typeof notifyApi.quiet !== 'function') return;
	await notifyApi.quiet({ refresh: true }).catch(() => null);
	loadNotifyStatus();
}

async function saveNotifyPrefs(patch) {
	const status = $('#notify-save-status');
	const res = await notifyApi.setPrefs(patch).catch((err) => ({ ok: false, error: err?.message }));
	if (res && res.ok) {
		inbox.prefs = res.prefs || { ...inbox.prefs, ...patch };
		status.hidden = true;
	} else {
		status.hidden = false;
		status.textContent = t('ui.notify.saveFailed', { error: res?.error || '?' });
	}
	renderNotifySettings();
	loadNotifyStatus();
}

if (notifyAvailable()) {
	notifyEl.enabled.addEventListener('change', (e) => saveNotifyPrefs({ enabled: e.target.checked }));
	notifyEl.direct.addEventListener('change', (e) => saveNotifyPrefs({ direct: e.target.checked }));
	notifyEl.toasts.addEventListener('change', (e) => saveNotifyPrefs({ toasts: e.target.checked }));
	notifyEl.critical.addEventListener('change', (e) => saveNotifyPrefs({ criticalBypass: e.target.checked }));

	$('#notify-test').addEventListener('click', async () => {
		const status = $('#notify-test-status');
		const btn = $('#notify-test');
		btn.disabled = true;
		const res = await notifyApi.test().catch((err) => ({ ok: false, error: err?.message }));
		btn.disabled = false;
		status.hidden = false;
		status.className = `field-status ${res?.ok ? 'success' : 'error'}`;
		status.textContent = res?.ok ? t('push.test.sent') : t('push.test.failed', { error: res?.error || '?' });
		setTimeout(() => { status.hidden = true; }, 6000);
	});

	$('#notify-dnd-btn').addEventListener('click', async (e) => {
		const active = e.currentTarget.dataset.active === '1';
		await notifyApi.dnd(active ? null : { minutes: 60 }).catch(() => null);
		loadNotifyStatus();
	});

	// "Im Portal ändern": portal tab "Meine Benachrichtigungen", signed in
	// (one-time login link with next=/portal#benachrichtigungen).
	$('#notify-quiet-portal').addEventListener('click', () => {
		if (!currentPortalUrl) return;
		if (typeof notifyApi.openQuietHours === 'function') notifyApi.openQuietHours();
		else portal.open({ next: '/portal#benachrichtigungen' });
	});

	$('.set-tab[data-tab="notify"]')?.addEventListener('click', () => { loadNotifyStatus(); refreshNotifyQuiet(); notifyRoutesView?.load(); });

	// "Wo Mitteilungen erscheinen" (core 1.191 push routes): GateControl, the
	// family chat or an own chat per kind — the same view as in the chat
	// settings (notify-routes.js). Hidden on servers / cores without it (and
	// until the server answered once, e.g. before the setup).
	if (window.GCNotifyRoutes && $('#notify-routes')) {
		let routesSeen = false;
		notifyRoutesView = window.GCNotifyRoutes.mount($('#notify-routes'), {
			api: notifyApi,
			t,
			skin: 'settings',
			toast: (msg) => {
				const status = $('#notify-save-status');
				status.hidden = false;
				status.textContent = msg;
				setTimeout(() => { status.hidden = true; }, 6000);
			},
			onState: (st) => {
				if (st === 'ready' || st === 'empty') routesSeen = true;
				$('#notify-routes-card').hidden = st === 'unsupported' || (st === 'error' && !routesSeen);
			},
			// the own chat a choice created / names (GateControl 1.192): into the chat list
			onChat: () => { chatView?.refreshList({ server: true }); },
		});
		notifyRoutesView.load();
	}
}

/**
 * A card link in a chat (Messenger 1.4 doorbell "Live-Bild", 1.6 notice
 * cards "Ganze Nachricht lesen"): a notice card's notification opens what a
 * click on it would (core notify.open → notify:navigate, e.g. Schule on the
 * message); otherwise this app's page for the route, else the plugin's
 * portal tab (one-time login link). → false: the portal is not reachable now.
 */
async function openCardRoute(route, target) {
	const notice = !!target && (!!target.topic || !!target.data);
	if (notice && notifyAvailable() && typeof notifyApi.open === 'function') {
		const r = await notifyApi.open(target).catch(() => null);
		if (r && r.ok) return true;
	}
	const own = NS.routeTarget(route, shownPages());
	if (own) {
		if (own.page === 'schule') openSchool(own.context);
		else if (own.page === 'gatedrop') openGateDrop(own.context);
		else if (own.page === 'vault') openVault(own.context);
		else navigateTo(own.page);
		return true;
	}
	const base = String(route || '').split('/')[0];
	return currentPortalUrl ? portal.open({ next: `/portal#${base}` }).catch(() => false) : false;
}

// ══════════════════════════════════════════════════════════
//  CHATS (GateControl Messenger)
//  Data: window.gatecontrol.chat (core MessengerService in main); the page
//  is built by chat-view.js (window.GCChatView) with chat-state.js. The nav
//  entry is shown only while the server offers the messenger.
// ══════════════════════════════════════════════════════════
function renderChatBadge(count) {
	const badge = $('#chats-badge');
	if (!badge) return;
	const n = Number(count) || 0;
	badge.hidden = n <= 0;
	badge.textContent = n > 99 ? '99+' : String(n);
	if (n > 0) badge.setAttribute('aria-label', t('chat.unreadBadge', { count: n }));
}

chatView = chatApi && window.GCChatView && $('#page-chats')
	? window.GCChatView.mount({
		root: $('#page-chats'),
		api: chatApi,
		notify: notifyAvailable() ? notifyApi : null,
		t,
		getLocale: () => window.gatecontrol.i18n.getLocale(),
		openInbox: (id) => openInbox(id),
		onStatus: (st) => {
			const show = !!st && st.state === 'available';
			$('#nav-chats').hidden = !show;
			if (!show) renderChatBadge(0);
			if (!show && currentPage === 'chats' && st && st.state === 'unavailable') navigateTo('status');
		},
		onUnread: (n) => renderChatBadge(n),
		// "Newer version of GateControl" banner (unknown chat features): the update check in Settings › Über.
		checkUpdate: () => { navigateTo('settings'); $('.set-tab[data-tab="about"]')?.click(); $('#btn-check-update')?.click(); },
		// A card's link: Messenger 1.6 notice cards open what a click on their notification
		// would; else the app's page or the plugin's page in the portal (doorbell "Live-Bild"
		// → plg-gatecontrol-door, one-time login link). → false without a portal (VPN not
		// connected): the chat page says so.
		openRoute: (route, target) => openCardRoute(route, target),
		openPortal: () => (currentPortalUrl ? portal.open().catch(() => false) : Promise.resolve(false)),
	})
	: null;

// ══════════════════════════════════════════════════════════
//  SCHULE (plugin gatecontrol-schule, WebUntis timetable)
//  Data: window.gatecontrol.school (core SchoolService in main); the page
//  is built by school-view.js (window.GCSchoolView) with school-state.js.
//  The nav entry is shown only while the server lists the plugin.
// ══════════════════════════════════════════════════════════
schoolView = schoolApi && window.GCSchoolView && $('#page-schule')
	? window.GCSchoolView.mount({
		root: $('#page-schule'),
		api: schoolApi,
		t,
		getLocale: () => window.gatecontrol.i18n.getLocale(),
		onStatus: (st) => {
			const show = !!st && st.state === 'available';
			$('#nav-schule').hidden = !show;
			if (!show && currentPage === 'schule' && st && st.state === 'unavailable') navigateTo('status');
		},
	})
	: null;

// ══════════════════════════════════════════════════════════
//  GATEDROP (plugin gatecontrol-gatedrop: send / receive files, text, links)
//  Data: window.gatecontrol.gatedrop (core GateDropService in main); the page
//  and the send dialog are built by gatedrop-view.js (window.GCGateDropView)
//  with gatedrop-state.js. The nav entry is shown only while the server lists
//  the plugin; files dropped on the window open the send dialog.
// ══════════════════════════════════════════════════════════
gatedropView = gatedropApi && window.GCGateDropView && $('#page-gatedrop')
	? window.GCGateDropView.mount({
		root: $('#page-gatedrop'),
		api: gatedropApi,
		t,
		getLocale: () => window.gatecontrol.i18n.getLocale(),
		// The dialog and notices need the design tokens of #app-root (.gc).
		dialogHost: $('#app-root'),
		onOpen: () => navigateTo('gatedrop'),
		onStatus: (st) => {
			const show = !!st && st.state === 'available';
			$('#nav-gatedrop').hidden = !show;
			if (!show && currentPage === 'gatedrop' && st && st.state === 'unavailable') navigateTo('status');
		},
	})
	: null;
if (gatedropView) {
	window.GCGateDropView.attachWindowDrop({
		view: gatedropView,
		api: gatedropApi,
		t,
		host: $('#app-root'),
		// The chat composer takes files itself.
		skip: (target) => !!(target.closest && target.closest('#page-chats')),
	});
}

// ══════════════════════════════════════════════════════════
//  VAULT (plugin gatecontrol-vault, end-to-end encrypted passwords)
//  Data: window.gatecontrol.vault (core VaultService in main); the page is
//  built by vault-view.js (window.GCVaultView) with vault-state.js. The nav
//  entry is shown only while the server lists the plugin; Strg+Alt+P opens
//  the quick search window (main/vault-quick.js). Community has no toasts:
//  the page shows its own notices.
// ══════════════════════════════════════════════════════════
vaultView = vaultApi && window.GCVaultView && $('#page-vault')
	? window.GCVaultView.mount({
		root: $('#page-vault'),
		api: vaultApi,
		t,
		getLocale: () => window.gatecontrol.i18n.getLocale(),
		openExternal: (url) => shell.openExternal(url),
		statusHost: $('#statusbar'),
		onStatus: (st) => {
			const show = !!st && st.state === 'available';
			$('#nav-vault').hidden = !show;
			if (!show && currentPage === 'vault' && st && st.state === 'unavailable') navigateTo('status');
		},
	})
	: null;

// ══════════════════════════════════════════════════════════
//  DNS-SCHUTZ (the DNS filter of the VPN devices, plugin gatecontrol-dns)
//  Data: window.gatecontrol.dnsProtect (core DnsProtectService in main); the
//  card on "Übersicht" is built by dns-view.js (window.GCDnsView) with
//  dns-state.js. It is shown only while the server reports a DNS protection
//  (`vpnDns` of GET permissions); the tray entries come from main.
// ══════════════════════════════════════════════════════════
dnsView = window.gatecontrol.dnsProtect && window.GCDnsView && $('#dns-protect') && $('#dns-protect-top')
	? window.GCDnsView.mount({
		host: $('#dns-protect'),
		topHost: $('#dns-protect-top'),
		api: window.gatecontrol.dnsProtect,
		t,
		getLocale: () => window.gatecontrol.i18n.getLocale(),
		isConnected: () => isConnected(),
	})
	: null;
// "Eine Seite geht nicht?" under it (dns-pages-view.js)
dnsPages = window.gatecontrol.dnsProtect && window.GCDnsPages && $('#dns-pages')
	? window.GCDnsPages.mount({ host: $('#dns-pages'), api: window.gatecontrol.dnsProtect, t, state: window.GCDnsState, title: 'card-title', getLocale: () => window.gatecontrol.i18n.getLocale() })
	: null;
// the app may start on another page
if (currentPage !== 'status') { dnsView?.hide(); dnsPages?.hide(); }

clientPolicy.onChange((st) => { onPolicyState(st); });
clientPolicy.get().then((st) => onPolicyState(st)).catch(() => {});
