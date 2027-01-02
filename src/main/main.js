/**
 * GateControl Client – Electron Main Process (Community)
 *
 * Thin wrapper around @gatecontrol/client-core.
 * All business logic lives in the core package.
 */

const { app, BrowserWindow, Tray, Menu, ipcMain: electronIpc, nativeImage, dialog, Notification, screen, nativeTheme, shell: electronShell, clipboard, safeStorage, powerMonitor, globalShortcut } = require('electron');
// Chats "Standort senden": navigator.geolocation from the Windows location
// service (Electron has no key for Google's network location).
if (process.platform === 'win32') app.commandLine.appendSwitch('enable-features', 'WinrtGeolocationImplementation');

// E2E test hooks (unpackaged dev runs only, see e2e-guard.js). Must run
// before any core service is required; a packaged build never loads them.
const e2e = require('./e2e-guard').loadE2eHooks({ app });
const path = require('path');

const {
  ApiClient,
  ConnectionMonitor,
  createSystem,
  TunnelControl,
  KillSwitchControl,
  remoteDesktopControl,
  UpdateControl,
  ClientPolicyService,
  clientPolicy: clientPolicyUtil,
  applyPolicyToStore,
  createLogger,
  createStores,
  registerBaseHandlers,
  validateWgConfig,
  // Shared helpers (unit-tested in core): pure tunnel/portal logic,
  // kill-switch startup recovery, tray icon, update key loader.
  reconnectDelay,
  waitForHandshake,
  networkAddresses,
  shouldOpenPortal,
  recoverKillSwitch,
  createConnectionFlow,
  createAutoConnect,
  inOrder,
  createTrayIcon,
  formatBytesShort,
  loadUpdatePublicKey,
  updateMenuItems,
  updateToast,
  createUpdateInstaller,
  installErrorText,
  afterUpdate,
  createSupportBundleSender,
  collectSupportBundle,
  getMachineFingerprint,
  // Notification center: push stream from the own server, toasts, inbox,
  // tray entries (core docs/notification-center.md).
  PushClient,
  NotificationCenter,
  PushControl,
  notifyMenuItems,
  // Chats (GateControl Messenger): data, live events, outbox, chat toasts
  // (core docs/messenger.md).
  MessengerService,
  ChatNotifier,
} = require('@gatecontrol/client-core');
// Files, folders and links open through the desktop of the person (core utils/reveal.js).
const { explorerShell } = require('@gatecontrol/client-core');
const { openedDir } = require('@gatecontrol/client-core/src/utils/admin-dir');
// Window guard for every webContents (core utils/window-guard).
const { installWindowGuard, guardIpc } = require('@gatecontrol/client-core');
// Autostart: Task Scheduler task from a task XML (core utils/autostart-task).
const { autostartTask, windowsPaths } = require('@gatecontrol/client-core');
const { createAutostart } = require('./autostart');
const { switchKillSwitch, liftKillSwitch, OTHER } = require('./killswitch-setting');
const { createBlockExit, crashed } = require('./block-exit');
const { createStartGuard } = require('./start-guard');
const { rememberSize } = require('./window-size');
const { execFile } = require('child_process');
const { promisify } = require('util');
// Schule (plugin gatecontrol-schule): WebUntis timetable (core services/school.js).
const { SchoolService } = require('@gatecontrol/client-core');
// Vault (plugin gatecontrol-vault): end-to-end encrypted password manager
// (core docs/vault.md); quick search window on Strg+Alt+P.
const { VaultService, windowsHello } = require('@gatecontrol/client-core');
const { setupVaultQuick } = require('./vault-quick');
// GateDrop (plugin gatecontrol-gatedrop): send / receive files, LAN listener,
// "Senden an" in the Explorer (core services/gatedrop.js).
const { GateDropService, gatedropShell } = require('@gatecontrol/client-core');
// DNS-Schutz (plugin gatecontrol-dns): the DNS filter of the VPN devices — the card on "Übersicht" and the
// tray entries (core services/dns-protect.js, utils/dns-protect.js).
const { DnsProtectService, dnsProtectUtil } = require('@gatecontrol/client-core');
// the plugins' quick actions (core ≥ client-core#138): the core preload offers quickactions:* — served here
const { QuickActionsService } = require('@gatecontrol/client-core');
const { setupGateDrop } = require('./gatedrop');
const { shortDeviceId, withDeviceId } = require('./device-id');
const { setupNotifications } = require('./notifications');
const { setupMessenger } = require('./messenger');

const { i18n } = require('@gatecontrol/client-core');
const { t, setLocale, getLocale, resolveLocale } = i18n;
// the texts of this app, also for what the main process says
i18n.registerTranslations('de', require('../i18n/de.json'));
i18n.registerTranslations('en', require('../i18n/en.json'));

// ── Logging ──────────────────────────────────────────────────
const log = createLogger();

// ── Single Instance Lock ─────────────────────────────────────
// app.quit() is asynchronous — without exiting here the second instance
// would go on to create stores, services and IPC handlers.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
	app.exit(0);
	process.exit(0);
}

// Electron's shell; files, folders and links through the desktop of the person (core utils/reveal.js), for every service and IPC
// handler; e2e runs keep the test hooks' own.
const shell = explorerShell(electronShell, {
	platform: e2e ? 'e2e' : process.platform,
	log: { warn: (...a) => log.warn(...a) },
	onError: (err) => showNotification(t('ui.open.title'), t(err.code === 'no_desktop' || err.code === 'timeout' ? 'ui.open.desktop' : 'ui.open.failed'), { collapseKey: 'open', force: true }),
	// a copy in the folder of openedDirOf() cannot be changed there; when Windows refuses the notification, the window shows it
	onOpened: (file) => { if (openedBase && openedBase !== app.getPath('temp') && path.resolve(file).startsWith(openedBase + path.sep)) showNotification(t('ui.open.copyTitle'), t('ui.open.copy'), { collapseKey: 'open', force: true }); },
});
// Geöffnete Kopien: im Ordner für temporäre Dateien. Läuft die App unter einem anderen Windows-Konto, in einem Ordner, den
// nur die angemeldete Person lesen kann; der Deinstaller räumt ihn weg (scripts/installer.nsh GC_OPENED_DIR).
let openedBase = null;
const openedDirOf = () => (openedBase = openedBase || openedDir('GateControl Community Dateien', app.getPath('temp'), { log }));

// ── Fenster-Schutz ───────────────────────────────────────────
// Every window (main window, Vault quick search, …): only the app's own
// pages, http(s) links in the system browser, no new windows, no <webview>
// (core utils/window-guard). Links of the renderer go through
// shell:open-external and are not affected.
installWindowGuard(app, {
	appRoots: [path.join(__dirname, '..', 'renderer')],
	getShell: () => shell,
	log,
});

// ── Store ────────────────────────────────────────────────────
const { store } = createStores({
  userDataPath: app.getPath('userData'),
  log,
});

// ── Globale Referenzen ───────────────────────────────────────
let mainWindow = null;
let tray = null;
let wgService = null;
let killSwitch = null;
let beforeUpdate = null; // der Installer hat die App nach einem Update gestartet: was davor war (Core after-update)
let rdpAllow = null;
let apiClient = null;
let system = null; // what needs administrator rights (core src/system)
let dnsRulesUsed = false; // a tunnel since the start: only then there are DNS rules for device names to remove
let clientPolicy = null;
let connectionMonitor = null;
let updater = null;
let supportBundle = null; // "Support-Paket senden" (core src/support/sender.js)
let notifications = null; // notification center (./notifications.js), one per app lifetime
let chats = null; // messenger (./messenger.js), one per app lifetime
let school = null; // Schule (core SchoolService), one per app lifetime
let vault = null; // Vault (core VaultService), one per app lifetime
let vaultQuick = null; // Vault quick search window (./vault-quick.js)
let gatedrop = null; // GateDrop (./gatedrop.js), one per app lifetime
let dnsProtect = null; // DNS-Schutz (core DnsProtectService), one per app lifetime
let quickActions = null; // the plugins' quick actions (core QuickActionsService), one per app lifetime
let dnsProtectTray = '[]'; // what the tray entries of DNS-Schutz last showed
let configPollTimer = null; // config/check poll (see scheduleConfigPoll)
let configCheck = null; // running config check (shared by poll and push)
let trayState = 'disconnected'; // last state drawn in the tray (refresh on unread / DND changes)
let pendingUpdate = null;
let blockExit = null; // der Ausweg aus der Sperre, wenn die App weg ist (block-exit.js)
let crashBack = null; // sie endete, während es sperrte, das ist der Start danach: { failed }, bis das VPN steht
// Version for which the "Update erforderlich" notification was already shown
// in this session (shown again on every app start while still required).
let mandatoryNotifiedVersion = null;

// ── State ────────────────────────────────────────────────────
let tunnelState = {
	connected: false,
	interface: null,
	endpoint: null,
	handshake: null,
	rxBytes: 0,
	txBytes: 0,
	uptime: 0,
	connectedSince: null,
};

// ── Portal state ─────────────────────────────────────────────
let portalUrl = null;
let autoOpenPortal = false;
let portalOpenedSince = null;

// ── Pfade ────────────────────────────────────────────────────
const RESOURCES_PATH = app.isPackaged
	? path.join(process.resourcesPath, 'resources')
	: path.join(__dirname, '..', '..', 'resources');

const WG_CONFIG_DIR = path.join(app.getPath('userData'), 'wireguard');
const WG_CONFIG_FILE = path.join(WG_CONFIG_DIR, 'gatecontrol0.conf');

// ── Helpers ──────────────────────────────────────────────────
// Opens the portal (https only). Asks the server for a fresh one-time login
// link right before every open and falls back to the plain portal URL
// (core utils/portal.js). Used by auto-open, tray and the "Portal öffnen" button.
// Push actions (open_portal: target) and "Ruhezeiten im Portal ändern" pass
// a portal tab ('/portal#benachrichtigungen'); it goes to the server as `next`.
function openPortalSafe(target) {
	let opts;
	if (typeof target === 'string') opts = { path: target };
	else if (target && typeof target.next === 'string') opts = { next: target.next };
	return createPortalOpener({ apiClient, getPortalUrl: () => portalUrl, log })
		.open(opts)
		.catch(() => false);
}

// ── Tray Icon (Sun/Star design, drawn by core) ──────────────
function getIcon(state) {
	return createTrayIcon(nativeImage, state);
}

function updateTray(state) {
	trayState = state;
	if (!tray) return;

	// Unread push notifications: dot on the tray icon.
	tray.setImage(createTrayIcon(nativeImage, state, { badge: !!notifications?.badge() || !!chats?.badge() }));

	const statusText = state === 'connected' ? t('status.connected')
		: state === 'connecting' ? t('status.connecting')
		: t(killSwitch?.enabled ? 'ui.tunnel.offBlocked' : 'status.disconnected');

	let tooltip = `GateControl – ${statusText}`;
	if (tunnelState.connected) {
		const serverUrl = store.get('server.url', '');
		if (serverUrl) tooltip += `\n${serverUrl}`;
		if (tunnelState.connectedSince) {
			const dur = Math.floor((Date.now() - new Date(tunnelState.connectedSince).getTime()) / 1000);
			const h = Math.floor(dur / 3600);
			const m = Math.floor((dur % 3600) / 60);
			const duration = `${h > 0 ? h + 'h ' : ''}${m}m`;
			tooltip += `\n${t('tray.connectedSince', { duration })}`;
		}
		const rx = tunnelState.rxBytes || 0;
		const tx = tunnelState.txBytes || 0;
		tooltip += `\n↓ ${formatBytesShort(rx)}  ↑ ${formatBytesShort(tx)}`;
	}
	const unreadLine = notifications?.tooltip(t);
	if (unreadLine) tooltip += `\n${unreadLine}`;
	const chatLine = chats?.tooltip(t);
	if (chatLine) tooltip += `\n${chatLine}`;
	tray.setToolTip(tooltip);

	// "DNS-Schutz: aktiv" with "DNS-Schutz unterbrechen" ▸ durations, or "… wieder einschalten" (core
	// dnsProtectMenuItems); nothing while the server reports no DNS protection
	const dnsItems = dnsProtect && dnsProtectUtil ? dnsProtectUtil.dnsProtectMenuItems({
		snapshot: dnsProtect.snapshot(),
		t,
		locale: getLocale(),
		pause: (how) => changeDnsProtect(() => dnsProtect.pause(how)),
		resume: () => changeDnsProtect(() => dnsProtect.resume()),
	}) : [];

	// "Mitteilungen · n neu" and "Nicht stören für 1 Stunde" (core notifyMenuItems)
	const notifyItems = [
		...(chats ? chats.menuItems(t, () => { showWindow(); mainWindow?.webContents.send('navigate', 'chats'); }) : []),
		...(notifications ? notifications.menuItems(t) : []),
		...(gatedrop ? gatedrop.menuItems(t) : []),
	];

	// Ready update: a mandatory one goes to the top, an optional one stays below
	const updateItems = updateMenuItems({
		update: pendingUpdate,
		mandatory: !!updater?.isMandatory(),
		t,
		install: () => installUpdateFromTray(),
	});

	const contextMenu = Menu.buildFromTemplate([
		{
			label: `GateControl – ${statusText}`,
			enabled: false,
			icon: getIcon(state),
		},
		{ type: 'separator' },
		...updateItems.top,
		...(notifyItems.length ? [...notifyItems, { type: 'separator' }] : []),
		{
			label: `${state === 'connected' ? '⬤' : '○'} ${statusText}`,
			enabled: false,
		},
		...((store.get('server.url', '') || tunnelState.endpoint) ? [{
			label: `Server: ${store.get('server.url', '') || tunnelState.endpoint}`,
			enabled: false,
		}] : []),
		...(tunnelState.handshake ? [{
			label: `Handshake: ${tunnelState.handshake}`,
			enabled: false,
		}] : []),
		{ type: 'separator' },
		{
			label: state === 'connected' ? t('action.disconnect') : state === 'connecting' ? t('action.cancel') : t('action.connect'),
			// Always-on policy: no manual disconnect
			enabled: !(state !== 'disconnected' && policyLocks().disconnect),
			click: () => state === 'disconnected' ? connectTunnel() : disconnectTunnel({ byPerson: true }),
		},
		// Gescheitert, und der Kill-Switch sperrt weiter: Abbrechen hebt das auf
		...(state === 'disconnected' && killSwitch?.enabled && cancelLifts() ? [{ label: t('action.cancel'), click: () => disconnectTunnel({ byPerson: true }) }] : []),
		...(dnsItems.length ? [{ type: 'separator' }, ...dnsItems] : []),
		{ type: 'separator' },
		{
			label: policyLocks().killSwitch ? `${t('killswitch.label')} (${t('policy.lockedHint')})` : t('killswitch.label'),
			type: 'checkbox',
			checked: store.get('tunnel.killSwitch', false),
			enabled: !policyLocks().killSwitch,
			click: (item) => toggleKillSwitch(item.checked),
		},
		{ type: 'separator' },
		{
			label: t('tray.openWindow'),
			click: () => showWindow(),
		},
		{
			label: t('tray.settings'),
			click: () => {
				showWindow();
				mainWindow?.webContents.send('navigate', 'settings');
			},
		},
		...updateItems.bottom,
		...(portalUrl ? [
			{ type: 'separator' },
			{
				label: t('portal.open'),
				click: () => openPortalSafe(),
			},
		] : []),
		{ type: 'separator' },
		{
			label: t('tray.quit'),
			click: () => quitApp(),
		},
	]);

	tray.setContextMenu(contextMenu);
}

// ── Fenster ──────────────────────────────────────────────────
function createWindow() {
	// Sidebar layout (redesign): default 1040×720 DIP, resizable down to a
	// compact icon-rail layout at 760×560. Size is remembered in DIP.
	const DEFAULT_SIZE = { width: 1040, height: 720 };
	const MIN_SIZE = { width: 760, height: 560 };
	const saved = store.get('app.windowSize', null);
	const work = screen.getPrimaryDisplay().workAreaSize;
	const clamp = (v, min, max) => Math.max(min, Math.min(max, Math.round(v)));
	const width = clamp(saved?.width || DEFAULT_SIZE.width, MIN_SIZE.width, Math.max(MIN_SIZE.width, work.width));
	const height = clamp(saved?.height || DEFAULT_SIZE.height, MIN_SIZE.height, Math.max(MIN_SIZE.height, work.height));

	const themeSetting = store.get('app.theme', 'dark');
	const isLight = themeSetting === 'light' || (themeSetting === 'system' && !nativeTheme.shouldUseDarkColors);

	mainWindow = new BrowserWindow({
		width,
		height,
		minWidth: MIN_SIZE.width,
		minHeight: MIN_SIZE.height,
		resizable: true,
		frame: false,
		backgroundColor: isLight ? '#F3F5F8' : '#0D1015',
		titleBarStyle: 'hidden',
		show: false,
		icon: app.isPackaged
			? path.join(process.resourcesPath, 'resources', 'icons', 'app-icon.png')
			: path.join(__dirname, '..', '..', 'build', 'icon.ico'),
		webPreferences: {
			preload: path.join(__dirname, 'preload.js'),
			nodeIntegration: false,
			contextIsolation: true,
			sandbox: false,
		},
	});

	mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

	mainWindow.once('ready-to-show', () => {
		if (beforeUpdate ? !beforeUpdate.hidden : !store.get('app.startMinimized', true)) {
			mainWindow.show();
		}
	});

	rememberSize(mainWindow, { store, log });

	mainWindow.on('close', (e) => {
		if (!app.isQuitting) {
			e.preventDefault();
			mainWindow.hide();
		}
	});

	mainWindow.on('closed', () => {
		mainWindow = null;
	});

	// Vault auto-lock "immediately" (0): the window goes to the tray / taskbar.
	mainWindow.on('session-end', () => store.set('endedWithWindows', true)); // Windows beendet sie, kein Absturz
	mainWindow.on('hide', () => vault?.windowHidden());
	mainWindow.on('minimize', () => vault?.windowHidden());
}

/** The app's theme resolved to dark / light (Vault quick search window). */
function resolvedAppTheme() {
	const stored = store.get('app.theme', 'dark');
	if (stored === 'system') return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
	return stored === 'light' ? 'light' : 'dark';
}

function showWindow() {
	if (!mainWindow) {
		createWindow();
		mainWindow.show();
	} else {
		mainWindow.show();
		mainWindow.focus();
	}
}

// ── WireGuard Tunnel ─────────────────────────────────────────
/** Ein Ablauf für Verbinden, Neuverbinden und Trennen (Core connection-flow): Wer trennt, beendet, was gerade läuft. */
let onlyOldAddress = false; // zuletzt am Server gescheitert, und sein Name ließ sich nicht auflösen
const flow = createConnectionFlow({
	log,
	tunnel: {
		connect: () => wgService.connect(),
		disconnect: () => wgService.disconnect(),
	},
	killSwitch: {
		wanted: () => killSwitchApplies(),
		enabled: () => killSwitch.enabled === true,
		enable: async () => {
			await killSwitch.enable();
			broadcastState(tunnelStatus()); // das Fenster sagt schon beim Verbinden, dass er sperrt
		},
	},
	// Erst wenn der Server geantwortet hat, steht das VPN: Der Adapter entsteht auch mit einer Konfiguration, die nicht mehr gilt.
	// Wartet niemand davor, bekommt ein langsamer Server mehr Zeit.
	verify: async ({ auto, calm }) => {
		const ok = await waitForHandshake(() => wgService.getStats(), { timeoutMs: auto ? 30000 : 10000, intervalMs: calm ? 2000 : 250 });
		if (ok) store.delete('tunnel.killSwitchPaused'); // ab jetzt sperrt er wieder: Der Ablauf fragt gleich danach
		onlyOldAddress = !ok && killSwitch.enabled && await wgService.onlyOldAddress(); // gesperrt ist auch die Frage nach seinem Namen
		return ok;
	},
	addresses: () => networkAddresses(), // beim Wiederherstellen: Kommt ein Netz zurück, wird der Tunnel gleich neu aufgebaut
	reconnectDelay,
});

const connecting = { prepare: prepareConnect, connected: tunnelConnected, failed: connectFailed };
const connectTunnel = () => { autoConnect.byHand(); return flow.connect(connecting); };
/** Beim Start, bei „immer verbunden“ und nach einem gescheiterten Neustart: still, bis es klappt (Core auto-connect). */
const autoConnect = createAutoConnect({ flow, handlers: connecting, wanted: () => store.get('tunnel.autoConnect', true) === true, log });
// „Automatisch verbinden“ ausgeschaltet: Versuche, die nur deshalb laufen, enden
store.onDidChange('tunnel.autoConnect', () => { if (autoConnect.wantsNoMore()) disconnectTunnel(); });

// Der Server war vor dem Verbinden nicht erreichbar, etwa weil der Kill-Switch schon sperrt: nach dem Verbinden nachholen
let configMissed = false;

async function prepareConnect(run) {
	log.info('Tunnel-Verbindung wird aufgebaut...');
	connectionMonitor.stop();
	updateTray('connecting');
	broadcastState('connecting');

	const serverUrl = store.get('server.url');
	const apiKey = store.get('server.apiKey');

	configMissed = false;
	if (serverUrl && apiKey) {
		let fetchedConfig = null;
		try {
			// Ohne jemanden davor und mit einer Konfiguration auf dem PC wird nicht lange gewartet
			const timeout = run.auto && require('fs').existsSync(WG_CONFIG_FILE) ? 5000 : undefined;
			fetchedConfig = await run.step(() => apiClient.fetchConfig({ timeout }));
		} catch (err) {
			run.check(); // getrennt: kein Fehler des Abrufs
			log.warn('Config-Abruf fehlgeschlagen, nutze lokale Config:', err.message);
			configMissed = true;
		}
		if (fetchedConfig) {
			// Fail-closed: validate before overwriting the existing config.
			// A bad fetch must NOT clobber a good local config; abort the connect.
			const validation = validateWgConfig(fetchedConfig);
			if (!validation.ok) {
				throw new Error('Invalid WireGuard config: ' + validation.errors.join(', '));
			}
			if (validation.warnings && validation.warnings.length > 0) {
				log.warn('Config-Warnungen: ' + validation.warnings.join(', '));
			}
			await run.step(() => wgService.writeConfig(WG_CONFIG_FILE, fetchedConfig));
			rememberInternalDns();
			log.info('Konfiguration vom Server aktualisiert');
		}
	}
	// Erste Einrichtung oder ein anderer Server, der noch nicht antwortet: Es gibt nichts, womit verbunden werden könnte
	if (!require('fs').existsSync(WG_CONFIG_FILE)) throw Object.assign(new Error('No WireGuard configuration'), { code: 'no_config' });
}

async function tunnelConnected(run) {
	tunnelState.connected = true;
	if (crashBack) {
		crashBack = null;
		showNotification(t('ui.crash.backTitle'), t('ui.crash.back'), { force: true });
	}
	tellFreed();
	tunnelState.connectedSince = new Date();

	updateTray('connected');
	broadcastState('connected');
	// DNS-Schutz: with the tunnel up the server may be reachable (again) — ask now, not at the next interval
	dnsProtect?.refresh().catch(() => {});

	// ── Portal auto-open (Task 7) ────────────────────────────
	async function refreshPortalUrl() {
		await run.step(() => apiClient.getPermissions());
		portalUrl = apiClient.portalUrl;
		autoOpenPortal = apiClient.autoOpenPortal;
		// ponytail: getPermissions() never throws (catches internally); on failure
		// apiClient.portalUrl retains its previous value (preserve-last-known).
		if (!portalUrl) log.warn('portal url fetch returned empty');
	}
	await refreshPortalUrl();
	if (!portalUrl) { await run.pause(1500); await refreshPortalUrl(); }
	updateTray('connected'); // refresh so portal item appears
	if (mainWindow) mainWindow.webContents.send('portal-url', portalUrl);
	const since = tunnelState.connectedSince ? tunnelState.connectedSince.getTime() : Date.now();
	if (shouldOpenPortal({ portalUrl, autoOpenPortal, connectedSince: since, lastOpenedSince: portalOpenedSince })) { portalOpenedSince = since; openPortalSafe(); }

	connectionMonitor.start();
	if (configMissed) checkConfigNow();

	showNotification(t('notify.connected'), t('notify.connected'), { collapseKey: 'tunnel' });
	log.info('Tunnel erfolgreich verbunden');

	// Report OS hostname for internal DNS (best-effort, once per session).
	// The server rate-limits to 3/min/token; calling once on connect is
	// well within the budget and lets the admin see DESKTOP-xxx show up
	// automatically in the peer list.
	try {
		const os = require('os');
		const raw = os.hostname();
		const sanitized = ApiClient.sanitizeHostnameForDns(raw);
		if (sanitized && apiClient) {
			apiClient.reportHostname(sanitized).catch(() => { /* best-effort */ });
		}
	} catch (err) {
		log.debug('Hostname report skipped:', err.message);
	}

	// Install the NRPT rules for *.<zone> (peer hostnames, one rule per zone
	// the server answers) so Windows routes those queries to the VPN-internal
	// dnsmasq instead of the default resolver fan-out (which caches a
	// public-side NXDOMAIN first). force: also replaces rules a killed
	// process left behind.
	dnsRulesUsed = true;
	syncPeerDnsRules({ force: true }).catch((e) =>
		log.debug('NRPT install failed:', e && e.message));

	checkPeerExpiry();
}

/** Der VPN-Server antwortet nicht: warum vielleicht, und was hilft. */
function noAnswerText() {
	if (!cancelLifts()) return t(onlyOldAddress ? 'ui.tunnel.oldAddressAdmin' : 'notify.noHandshake');
	return `${t(onlyOldAddress ? 'notify.oldAddress' : 'notify.noHandshake')} ${t('ui.tunnel.signInPage')}`;
}

function connectFailed(err, { aborted }) {
	// Scheitert es, bevor der Tunnel angefasst wurde, steht der bisherige noch und wird weiter überwacht
	tunnelState.connected = flow.up;
	if (flow.up) connectionMonitor.start();
	if (!aborted && !flow.up) noVpnAfterCrash();
	if (!aborted && !flow.up && autoConnect.quiet) {
		log.warn('Verbinden ohne Zutun fehlgeschlagen, es wird wiederholt:', err.message);
		// Der PC ist offen, obwohl er gesperrt sein soll: Das wird gleich gesagt, einmal
		if (err.code === 'kill_switch' && !killSwitch.enabled && autoConnect.tell()) notifyKillSwitch('ui.killswitch.onFailedOpen');
		return; // das Fenster sagt weiter „verbinde“
	}
	updateTray(flow.up ? 'connected' : 'disconnected');
	if (aborted) {
		// Jemand hat den Tunnel weggenommen: kein Fehler, keine Meldung
		broadcastState('disconnected');
		return;
	}
	log.error('Tunnel-Verbindung fehlgeschlagen:', err);
	const message = err.code === 'no_handshake' ? noAnswerText()
		: err.code === 'no_config' ? t('notify.noConfig')
		: err.code === 'kill_switch' ? t(killSwitch.enabled ? 'ui.killswitch.onFailedBlocking' : 'ui.killswitch.onFailedOpen')
			: err.message;
	broadcastState('error', message);
	showNotification(t('notify.connectionError'), message, { collapseKey: 'tunnel' });
}

// Internal DNS as the server reported it with the config or the config check:
// { domain, server, domains, primary }, null (off), or unset for servers that
// do not say — kept for connects where the config cannot be fetched.
function rememberInternalDns() {
	if (apiClient && apiClient.internalDns !== undefined) store.set('tunnel.internalDns', apiClient.internalDns);
	else store.delete('tunnel.internalDns');
}

// Peer hostnames (<host>.<zone>) → the server's dnsmasq, with the zones and
// resolver of this server (client-core utils/dns-rules.js), not fixed values:
// one rule per zone, own rules for zones no longer listed are removed.
async function syncPeerDnsRules({ force = false } = {}) {
	await system.names.update({ force });
}

/** Gewünscht, und niemand hat das Internet freigegeben, seit das VPN zuletzt stand */
const killSwitchApplies = () => store.get('tunnel.killSwitch', false) === true && store.get('tunnel.killSwitchPaused', false) !== true;

// ── Nach einem Absturz ───────────────────────────────────────
// Der Kill-Switch sperrt dann weiter, und die App kommt einmal von selbst wieder (block-exit.js). Ohne VPN sagt das Fenster,
// warum es kein Internet gibt, und lässt es freigeben, auch wenn die Richtlinie den Kill-Switch vorschreibt: Niemand soll ohne
// Ausweg dastehen. Steht das VPN, sperrt er wieder, und der Server erfährt davon.

function noVpnAfterCrash() {
	if (!crashBack || crashBack.failed) return;
	crashBack.failed = true;
	broadcastState(tunnelStatus());
	showWindow();
}

async function freeInternet() {
	// nur, was das Fenster nach einem Absturz fragt; das VPN kann gerade zurück sein
	if (!crashBack?.failed || flow.up) { broadcastState(tunnelStatus()); return { ok: false, late: true }; }
	store.set('tunnel.killSwitchPaused', true);
	rememberFreed(Date.now());
	crashBack = null;
	await flow.disconnect(() => takeTunnelDown(), { byPerson: true }).catch((err) => log.error('Internet freigeben:', err.message));
	broadcastState(tunnelStatus());
	return { ok: killSwitch.enabled !== true, other: killSwitch.why === OTHER }; // the other edition goes on blocking: said by taking the tunnel down
}

function rememberFreed(at) {
	log.warn('Kill-Switch: Das Internet wurde von Hand freigegeben');
	store.set('killSwitchFreed', [...(store.get('killSwitchFreed') || []), new Date(at).toISOString()].slice(-10));
}

/** Der Server erfährt es, sobald die App ihn erreicht; einer, der das noch nicht kennt, wird später wieder gefragt. */
async function tellFreed() {
	const all = store.get('killSwitchFreed') || [];
	if (!all.length) return;
	try {
		await apiClient.client.post('/api/v1/client/killswitch/freed', { at: all });
		store.set('killSwitchFreed', (store.get('killSwitchFreed') || []).slice(all.length));
	} catch (err) { log.info(`Kill-Switch: Der Server weiß es noch nicht: ${err.response?.status || err.message}`); }
}

/** Mit dem Fenster von Windows, wenn die App selbst nicht weiterkommt → freigeben? */
function askToFree(err) {
	return dialog.showMessageBoxSync({
		type: 'error', noLink: true, title: 'GateControl Community', message: t('ui.crash.title'),
		detail: [t('ui.crash.ended'), t('ui.crash.after'), t('ui.crash.menu'), err.message].join('\n\n'),
		buttons: [t('ui.crash.free'), t('ui.crash.keep')], defaultId: 1, cancelId: 1,
	}) === 0;
}

const blockedBefore = ({ withWindows = false, freedAt = null } = {}) => crashed({
	stateFile: path.join(app.getPath('userData'), 'killswitch-state.json'), wanted: killSwitchApplies(), withWindows, freedAt,
});

const killSwitchRequired = () => clientPolicy?.getPolicy().killSwitch === 'required';
/** Hebt Abbrechen die Sperre auf, wenn kein VPN steht? Nicht, wenn die Richtlinie den Kill-Switch oder das VPN vorschreibt. */
const cancelLifts = () => !killSwitchRequired() && !policyLocks().disconnect;
/** Steht kein VPN, bleibt die vorgeschriebene Sperre bei jedem Trennen und Neustarten; Beenden und Update heben sie selbst auf. */
const keepsBlock = () => !flow.up && killSwitchRequired();

/** byPerson: im Fenster oder im Tray, nicht von der App selbst. */
function disconnectTunnel({ byPerson = false } = {}) {
	const keepBlock = keepsBlock();
	if (byPerson) crashBack = null;
	return flow.disconnect(() => takeTunnelDown({ keepBlock }), { byPerson }).catch((err) => { connectFailed(err, { aborted: false }); });
}
/** Trennen und neu verbinden, notfalls mit weiteren Versuchen; trennt inzwischen jemand, bleibt es dabei. */
async function restartTunnel({ configIsNew = false } = {}) {
	let keepBlock = keepsBlock();
	if (killSwitch.enabled && killSwitchApplies()) {
		// Die Sperre bleibt zu: die neue Konfiguration holen, solange der bisherige Weg zum Server steht, dann den neuen
		// VPN-Server durchlassen, erst dann den Tunnel wechseln.
		const stops = flow.stops;
		if (!configIsNew) await refreshConfig();
		try { await killSwitch.enable(); } catch (err) { log.warn('Kill-switch before the restart:', err.message); }
		if (flow.stops !== stops) return false; // inzwischen hat jemand getrennt
		keepBlock = killSwitch.enabled;
	}
	return autoConnect.restart(() => takeTunnelDown({ keepBlock }));
}

/** Die Konfiguration vom Server auf den PC, wenn er antwortet und sie gilt. → ist sie eine andere? */
async function refreshConfig() {
	try {
		const { stops } = flow;
		const config = await apiClient.fetchConfig({ timeout: 5000 });
		if (!config || !validateWgConfig(config).ok || flow.stops !== stops) return false;
		rememberInternalDns();
		if (config === await wgService.readConfig(WG_CONFIG_FILE)) return false;
		await wgService.writeConfig(WG_CONFIG_FILE, config);
		return true;
	} catch (err) { log.warn('Config-Abruf fehlgeschlagen:', err.message); return false; }
}

/** Beim Wiederherstellen hat der VPN-Server nicht geantwortet: Ist das Gerät gesperrt, oder gilt eine neue Konfiguration? */
async function askServer() {
	const { stops } = flow;
	const [isNew] = await Promise.all([refreshConfig(), connectionMonitor.askPeer()]);
	if (isNew && flow.stops === stops) restartTunnel({ configIsNew: true }).catch((err) => log.warn('Neustart mit der neuen Konfiguration:', err.message));
}

async function takeTunnelDown({ keepBlock = false } = {}) {
	log.info('Tunnel wird getrennt...');
	const used = killSwitch.enabled || store.get('tunnel.killSwitch', false);
	let ks = null;
	// Kein Schritt hält den nächsten auf. Der Kill-Switch wird immer aufgehoben, auch wenn er gerade nicht als an gilt: Ein
	// beendetes Verbinden kann ihn noch eingeschaltet haben.
	const failed = await inOrder([
		['monitor', () => connectionMonitor.stop()],
		['names', () => (dnsRulesUsed ? system.names.clear() : undefined)],
		['tunnel', () => wgService.disconnect()],
		...(keepBlock ? [] : [['kill switch', async () => { ks = await liftKillSwitch({ killSwitch, log }); }, 90000]]),
	], { log });

	const stillUp = failed.includes('tunnel') && await wgService.isConnected().catch(() => false);
	tunnelState.connected = stillUp;
	if (!stillUp) tunnelState.connectedSince = null;
	tunnelState.rxBytes = 0;
	tunnelState.txBytes = 0;

	portalOpenedSince = null;
	portalUrl = null;
	if (mainWindow) mainWindow.webContents.send('portal-url', null);

	if (ks?.notice && (used || ks.blocking)) notifyKillSwitch(ks.notice);
	updateTray(stillUp ? 'connected' : 'disconnected');
	if (stillUp) {
		broadcastState('error', t('ui.tunnel.offFailed'));
		showNotification(t('notify.connectionError'), t('ui.tunnel.offFailed'), { collapseKey: 'tunnel', force: true });
		return;
	}
	broadcastState('disconnected');
	showNotification(t('notify.disconnected'), t('notify.disconnected'), { collapseKey: 'tunnel' });
	log.info('Tunnel getrennt');
}

// ── Client-Richtlinie ────────────────────────────────────────
function policyLocks() {
	return clientPolicyUtil.locks(clientPolicy ? clientPolicy.getPolicy() : null);
}

// Autostart via Task Scheduler (requireAdministrator: Windows does not start
// elevated programs from the Run key). Removes the old Run-key entry.
// Not in the e2e test (no changes to the system).
const LOGIN_ITEM = { path: process.execPath, args: ['--minimized'] };
const autostartAvailable = () => !!e2e || !app.isPackaged || windowsPaths.isInstalled();
const setAutostartTask = createAutostart({
	installed: autostartAvailable,
	autostartTask,
	execFile: promisify(execFile),
	getExePath: () => app.getPath('exe'),
	// Electron deletes the Run-key value by name (the AppUserModelId), whatever it holds.
	removeLoginItem: () => {
		const was = app.getLoginItemSettings(LOGIN_ITEM).openAtLogin;
		app.setLoginItemSettings({ ...LOGIN_ITEM, openAtLogin: false });
		if (was) log.info('Autostart: old Run-key entry removed');
	},
	log,
});
async function setAutostart(enabled) {
	if (e2e) return;
	await setAutostartTask(enabled === true);
}

/**
 * Apply the (cached or freshly fetched) client policy: force the store
 * values and act on what changed. Runs at start-up with the cached policy
 * (offline-safe) and on every policy change.
 */
async function applyClientPolicy({ startup = false } = {}) {
	if (!clientPolicy) return;
	const policy = clientPolicy.getPolicy();
	const changed = applyPolicyToStore(store, policy, log);
	if (Object.keys(changed).length) log.info(`Client policy applied: ${JSON.stringify(changed)}`);

	if (changed['tunnel.killSwitch'] === true && flow.up && !killSwitch.enabled) {
		try { await killSwitch.enable(); } catch (err) { log.error('Kill-switch (policy) failed:', err.message); }
	}
	if (Object.prototype.hasOwnProperty.call(changed, 'tunnel.killSwitch')) blockExit?.wanted(changed['tunnel.killSwitch'] === true);
	if (Object.prototype.hasOwnProperty.call(changed, 'app.startWithWindows')) {
		setAutostart(changed['app.startWithWindows']).catch((err) => log.warn('Autostart (policy) failed:', err.message));
	}
	if (!startup) {
		const hasServer = store.get('server.url', '') !== '';
		if (Object.prototype.hasOwnProperty.call(changed, 'tunnel.splitTunnel') && flow.up) { // nicht, während jemand trennt
			await restartTunnel();
		} else if (policy.autoConnect !== 'user' && hasServer && !tunnelState.connected && !flow.reconnecting) {
			autoConnect.run().catch(() => {});
		}
	}
	broadcastState(tunnelStatus());
	updateTray(trayState);
	mainWindow?.webContents.send('policy:changed', clientPolicy.getState());
}

function notifyKillSwitch(key) {
	showNotification(t('killswitch.label'), t(key), { force: true });
}

/** The person turns it on or off (window, tray): src/main/killswitch-setting.js. */
async function toggleKillSwitch(enabled) {
	store.delete('tunnel.killSwitchPaused');
	const ks = await switchKillSwitch({
		enabled: enabled === true, killSwitch, store, log, keepWish: true,
		enable: flow.up ? () => killSwitch.enable() : null,
	});
	blockExit?.wanted(ks.wanted || ks.blocking);
	if (ks.notice) notifyKillSwitch(ks.notice);
	// Ohne „Mit Windows starten“ ist nach einem Herunterfahren mit Sperre niemand da, der sie aufhebt oder erklärt
	else if (enabled === true && store.get('app.startWithWindows', true) !== true) showNotification(t('killswitch.label'), t('ui.killswitch.afterBoot'), { force: true });
	broadcastState(tunnelStatus());
	updateTray(trayState);
}

async function toggleRdpAllow(enabled) {
	store.set('tunnel.rdpAllow', enabled);

	if (enabled) {
		await rdpAllow.enable();
	} else {
		await rdpAllow.disable();
	}

	broadcastState(tunnelStatus());
}

// ── Reconnect Logic ──────────────────────────────────────────
async function handleDisconnect() {
	await flow.reconnect({
		started: () => {
			log.warn('Verbindungsabbruch erkannt, versuche Reconnect...');
			tunnelState.connected = false;
			updateTray('connecting');
			broadcastState('reconnecting');
		},
		silent: askServer,
		connected: () => {
			tunnelState.connected = true;
			tunnelState.connectedSince = new Date();
			updateTray('connected');
			broadcastState('connected');
			connectionMonitor.start();

			showNotification(t('notify.reconnected'), t('notify.reconnected'), { collapseKey: 'tunnel' });
			log.info('Reconnect erfolgreich');
		},
		failed: (err, { aborted }) => {
			updateTray('disconnected');
			if (aborted) { broadcastState('disconnected'); return; }
			log.error('Alle Reconnect-Versuche fehlgeschlagen');
			broadcastState('error', t('notify.reconnectFailed'));
			showNotification(t('notify.connectionError'), t('notify.reconnectFailed'), { collapseKey: 'tunnel', force: true });
		},
	});
}

// ── Notifications ────────────────────────────────────────────
// The app's own notifications go through the notification center: same toast
// code as push messages, respects "Nicht stören" and "Windows-Benachrichtigung
// anzeigen" unless opts.force (messages the user must see).
function showNotification(title, body, { priority = 'normal', collapseKey = null, force = false, onClick = null, actions = null } = {}) {
	if (!notifications) {
		// Before the services exist (should not happen) fall back to a plain toast.
		if (Notification.isSupported()) new Notification({ title: `GateControl: ${title}`, body }).show();
		return null;
	}
	return notifications.notify({ title: `GateControl: ${title}`, body, priority, collapseKey, force, onClick, actions });
}

// Tray: pause / resume the DNS protection. No window shows the result: the tray entry changes on success
// ('change' → updateTray), a refusal becomes a notification with the server's sentence.
function changeDnsProtect(run) {
	Promise.resolve().then(run).catch((err) => {
		log.warn(`DNS-Schutz: ${err.code || err.message}`);
		const refused = err.status >= 400 && err.status < 500 && /\s/.test(String(err.message));
		const error = refused ? err.message : t(err.code === 'network' || err.code === 'timeout' ? `dnsProtect.error.${err.code}` : 'dnsProtect.error.unavailable');
		notifications?.notify({ title: 'GateControl', body: t('dnsProtect.toast.failed', { error }), collapseKey: 'dns-protect', force: true });
	});
}

// ── Peer-Ablauf-Warnung ─────────────────────────────────
async function checkPeerExpiry() {
	try {
		const peerInfo = await apiClient?.getPeerInfo();
		if (!peerInfo?.expiresAt) return;

		const expiresAt = new Date(peerInfo.expiresAt);
		const now = new Date();
		const daysLeft = Math.ceil((expiresAt - now) / 86400000);

		if (daysLeft <= 0) {
			showNotification(t('notify.peerExpiredTitle'), t('notify.peerExpiredBody'));
			mainWindow?.webContents.send('peer-expiry', { daysLeft: 0, expiresAt: peerInfo.expiresAt });
		} else if (daysLeft <= 1) {
			showNotification(t('notify.peerExpiresTodayTitle'), t('notify.peerExpiresTodayBody'));
			mainWindow?.webContents.send('peer-expiry', { daysLeft, expiresAt: peerInfo.expiresAt });
		} else if (daysLeft <= 3) {
			showNotification(t('notify.peerExpiresSoonTitle'), t('notify.peerExpiresSoonBody', { days: daysLeft }));
			mainWindow?.webContents.send('peer-expiry', { daysLeft, expiresAt: peerInfo.expiresAt });
		} else if (daysLeft <= 7) {
			showNotification(t('notify.peerExpiryNotice'), t('notify.peerExpiresSoonBody', { days: daysLeft }));
			mainWindow?.webContents.send('peer-expiry', { daysLeft, expiresAt: peerInfo.expiresAt });
		}

		if (daysLeft <= 7) {
			log.info(`Peer läuft ab in ${daysLeft} Tagen (${peerInfo.expiresAt})`);
		}
	} catch (err) {
		log.debug('Peer-Ablauf-Prüfung fehlgeschlagen:', err.message);
	}
}

// ── Auto-Update UI ──────────────────────────────────────────
function showUpdateNotification(release) {
	if (release.mandatory) {
		notifyMandatoryUpdate(release);
	} else {
		notifyUpdate(release);
	}
	mainWindow?.webContents.send('update-ready', {
		version: release.version,
		releaseNotes: release.releaseNotes,
		mandatory: release.mandatory === true,
		channel: release.channel || null,
		minVersion: release.minVersion || null,
	});
}

// Toast of a ready update. A click on it (or "Jetzt installieren") runs the
// same install as the tray entry; the notification center keeps the
// Notification referenced, so the click still arrives later.
// (showNotification() puts "GateControl: " in front of the title.)
function notifyUpdate(info) {
	const o = updateToast(info, { t, install: () => installUpdateFromToast(), productName: 'GateControl' });
	showNotification(info.mandatory ? t('update.required') : t('update.title'), o.body, o);
}

// "Update erforderlich" notification, once per version and app session.
function notifyMandatoryUpdate(info) {
	if (!info?.version || mandatoryNotifiedVersion === info.version) return;
	mandatoryNotifiedVersion = info.version;
	notifyUpdate({ ...info, mandatory: true });
}

// Installs the update the updater has downloaded and verified (only the
// updater's verified state counts: a manual check may leave the cached
// release info unset or without an installer path).
// Core utils/update-install.js: the installer is re-hashed BEFORE the tunnel
// goes down (failure → the VPN stays), then the tunnel is disconnected and
// the kill switch lifted (the user's kill-switch preference stays, the new
// version re-enables it on connect), then the installer starts and is
// watched for a moment; a failed start reconnects the tunnel and returns the
// reason ({ ok:false, code, message, vpnRestored }) for the update card.
// Only a running installer ends the app.
let runUpdateInstall = null;
async function installUpdate() {
	if (!runUpdateInstall) {
		runUpdateInstall = createUpdateInstaller({
			getUpdater: () => updater,
			log,
			// auch ein Verbinden, das gerade läuft, endet vor dem Installer
			isConnected: () => tunnelState.connected || flow.busy || autoConnect.active,
			disconnect: () => disconnectTunnel(),
			reconnect: async () => {
				await connectTunnel();
				if (!tunnelState.connected) throw new Error('Tunnel nicht verbunden');
			},
			liftFirewall: async () => {
				if (killSwitch?.enabled) await killSwitch.disable();
			},
			isBlocking: () => killSwitch?.enabled === true,
			isOffByPerson: () => flow.offByPerson,
			onStarted: (was) => afterUpdate.remember(store, {
				...was,
				hidden: !mainWindow || !mainWindow.isVisible() || mainWindow.isMinimized(),
			}),
			quit: () => quitApp(),
			// Not downloaded / verified yet: it is fetched first — say so.
			onStatus: (state, info) => {
				if (state !== 'downloading') return;
				showNotification(t('update.title'), t('update.downloading', { version: info.version || '' }), { collapseKey: 'update', force: true });
			},
		});
	}
	return runUpdateInstall();
}

// Tray entry: no window shows the result, a failure becomes a notification.
function installUpdateFromTray({ ignoreBusy = false } = {}) {
	installUpdate().then((result) => {
		if (ignoreBusy && result?.code === 'busy') return;
		const text = installErrorText(result, t);
		if (!text) return;
		showNotification(t('update.installFailed'), text, { collapseKey: 'update', force: true, onClick: () => showWindow() });
	}).catch((err) => log.error('Update-Installation fehlgeschlagen:', err.message));
}

// Update toast (click / button): same as the tray; a second click while it
// runs (e.g. still downloading) is no error.
function installUpdateFromToast() {
	log.info('Update-Toast angeklickt – starte Installation');
	installUpdateFromTray({ ignoreBusy: true });
}

/** What was not sent when another server or token was set up: how many, never what. */
function notifyDropped(kind, count) {
	showNotification(t('ui.unsent.title'), t(`ui.unsent.${kind}${count === 1 ? 'One' : ''}`, { n: count }), { collapseKey: `unsent-${kind}`, force: true });
}

// ── IPC ──────────────────────────────────────────────────────
/** Was das Fenster zeigt, wenn sich etwas anderes geändert hat: Ein laufendes Verbinden ist nicht „getrennt“. */
function tunnelStatus() {
	if (flow?.busy && !flow.up) return flow.reconnecting ? 'reconnecting' : 'connecting';
	if (!flow.up && autoConnect.active) return 'connecting'; // Pause zwischen zwei Versuchen
	return tunnelState.connected ? 'connected' : 'disconnected';
}

function connectionState(status, error = null) {
	return {
		status,
		error,
		connected: tunnelState.connected,
		endpoint: store.get('server.url', '') || tunnelState.endpoint,
		handshake: tunnelState.handshake,
		rxBytes: tunnelState.rxBytes,
		txBytes: tunnelState.txBytes,
		rxSpeed: tunnelState.rxSpeed || 0,
		txSpeed: tunnelState.txSpeed || 0,
		connectedSince: tunnelState.connectedSince,
		killSwitch: store.get('tunnel.killSwitch', false),
		blocking: killSwitch?.enabled === true, // the kill switch blocks now
		afterCrash: crashBack?.failed === true && !flow?.up, // it goes on blocking since a crash, and there is no VPN yet
		rdpAllow: store.get('tunnel.rdpAllow', false),
		redirectedTo: apiClient?.redirectedTo || null, // the server sends the app to another address, and it does not follow
	};
}

function broadcastState(status, error = null) {
	mainWindow?.webContents.send('tunnel-state', connectionState(status, error));
	// Push stream follows the tunnel (path "via", mode vpn_only); only an
	// up/down change reconnects it, not the stats broadcasts.
	notifications?.tunnelChanged(tunnelState.connected);
}

// ── Config check (config/check) ──────────────────────────────
// New WireGuard config from the server: validate (fail-closed), write, and
// reconnect while the tunnel is up. Polled every app.configPollInterval,
// every 30 min while the push stream delivers config_changed (core
// PushControl.relaxedInterval), and right away on config_changed.
function checkConfigNow() {
	if (configCheck) return configCheck;
	configCheck = (async () => {
		try {
			const newConfig = await apiClient.checkConfigUpdate();
			// The zones for device names come with every answer, also without a new
			// config (the admin can change them, the config hash stays the same).
			if (apiClient.internalDns !== undefined) rememberInternalDns();
			if (!newConfig) {
				if (dnsRulesUsed && flow.up) await syncPeerDnsRules();
				return;
			}
			// Validate before applying — fail-closed via shared validator.
			const validation = validateWgConfig(newConfig);
			if (!validation.ok) {
				log.warn('Config update rejected: ' + validation.errors.join(', '));
				return;
			}
			if (validation.warnings && validation.warnings.length > 0) {
				log.warn('Config update warnings: ' + validation.warnings.join(', '));
			}
			// Nach einem Start ohne Abruf kennt der Server unseren Stand nicht und schickt auch denselben noch einmal
			if (newConfig === await wgService.readConfig(WG_CONFIG_FILE)) {
				if (dnsRulesUsed && flow.up) await syncPeerDnsRules();
				return;
			}
			log.info('Neue Konfiguration vom Server erhalten');
			await wgService.writeConfig(WG_CONFIG_FILE, newConfig);
			if (flow.up) await restartTunnel({ configIsNew: true }); // nicht, während jemand trennt
		} catch (err) {
			log.debug('Config-Poll fehlgeschlagen:', err.message);
		}
	})().finally(() => { configCheck = null; });
	return configCheck;
}

function scheduleConfigPoll() {
	if (configPollTimer) clearTimeout(configPollTimer);
	const normal = store.get('app.configPollInterval', 300) * 1000;
	const control = notifications?.pushControl;
	const ms = control ? control.relaxedInterval('config', normal) : normal;
	configPollTimer = setTimeout(() => {
		checkConfigNow().finally(() => scheduleConfigPoll());
	}, ms);
}

// ── App Lifecycle ────────────────────────────────────────────
async function initServices() {
	// What needs administrator rights, behind one interface (core src/system). The orders carry no names, addresses or
	// files: where the configuration, the DNS rules and the server for updates come from is said here, once.
	system = createSystem({
		log,
		edition: 'community',
		exePath: process.execPath,
		resourcesPath: RESOURCES_PATH,
		// Nur signierte Updates: ohne echten Public Key (Ed25519, build/update-signing.pub) bleibt der Updater aus.
		publicKey: loadUpdatePublicKey({ appRoot: path.join(__dirname, '..', '..') }),
		source: {
			config: () => wgService.readConfig(WG_CONFIG_FILE),
			split: async () => (store.get('tunnel.splitTunnel') ? store.get('tunnel.splitRoutes', '') : null),
			server: async () => ({ url: store.get('server.url', ''), key: store.get('server.apiKey', '') }),
			names: async () => {
				const wgConfig = await wgService.readConfig(WG_CONFIG_FILE);
				// The tunnel may have gone down while the config was read.
				return flow.up ? { internalDns: store.get('tunnel.internalDns'), wgConfig } : null;
			},
		},
	});

	const fs = require('fs');
	if (!fs.existsSync(WG_CONFIG_DIR)) {
		fs.mkdirSync(WG_CONFIG_DIR, { recursive: true });
	}

	wgService = new TunnelControl(system.tunnel, { log });
	killSwitch = new KillSwitchControl(system.killSwitch);
	blockExit = createBlockExit({ log, lang: () => (getLocale() === 'en' ? 'en' : 'de'), ...(e2e ? { os: { platform: 'e2e' } } : {}) });
	for (const order of ['enable', 'disable', 'recoverStaleState', 'endTry']) {
		const go = killSwitch[order].bind(killSwitch);
		killSwitch[order] = async (...args) => { try { return await go(...args); } finally { blockExit.blocks(killSwitch.enabled === true); } };
	}
	rdpAllow = remoteDesktopControl(system.remoteDesktop).allow;
	apiClient = new ApiClient(
		store.get('server.url', ''),
		store.get('server.apiKey', ''),
		log,
		store.get('server.peerId', '') || null,
		{ clientVersion: require('../../package.json').version, scopeUrl: store.get('server.scopeUrl', '') || null, clientType: 'community' }
	);

	// The server only became https: both addresses are kept together, for what is stored with the first one it is the same server.
	apiClient.onHttps = ({ url, before }) => { store.set('server', { ...store.get('server'), url, scopeUrl: before }); };
	apiClient.onRedirect = () => broadcastState(tunnelStatus());

	// Client policies from the server (kill switch / auto-connect / autostart /
	// split modes / settings + server lock), cached for offline use.
	clientPolicy = new ClientPolicyService({
		apiClient, store, log,
		interval: store.get('app.configPollInterval', 300) * 1000,
	});
	apiClient.onPolicyVersion = (v) => { clientPolicy.noteVersion(v); };
	clientPolicy.onChange(() => { applyClientPolicy().catch((err) => log.warn('Client policy apply failed:', err.message)); });

	// Notification center: one push client + center for the app's lifetime
	// (apiClient.configure() changes URL/token in place, a server:setup resets
	// the center through the core IPC handlers).
	notifications = setupNotifications({
		app, store, log, apiClient,
		PushClient, NotificationCenter, notifyMenuItems,
		protocol: 'gatecontrol-community',
		toastImagePath: path.join(RESOURCES_PATH, 'icons', 'app-icon.png'),
		showWindow: () => showWindow(),
		openPortal: (portalPath) => openPortalSafe(portalPath),
		isTunnelUp: () => tunnelState.connected,
		isKillSwitchActive: () => !!(killSwitch?.enabled || store.get('tunnel.killSwitch', false)),
		getWgConfigPath: () => WG_CONFIG_FILE,
		// E2E runs must not register a URL handler on the test machine.
		registerProtocol: !e2e,
		onChange: () => updateTray(trayState),
	});

	// Chats: messenger on the same push stream, chat toasts with reply field.
	chats = setupMessenger({
		store, log, apiClient, notifications,
		MessengerService, ChatNotifier,
		protocol: 'gatecontrol-community',
		toastImagePath: path.join(RESOURCES_PATH, 'icons', 'app-icon.png'),
		dataDir: app.getPath('userData'),
		tmpDir: app.getPath('temp'),
		showWindow: () => showWindow(),
		getMainWindow: () => mainWindow,
		onChange: () => updateTray(trayState),
	});
	// taken here, before any window asks (chat:status): said once; what was there before this listener too
	const chatsDropped = () => { const n = chats.messenger.takeDropped(); if (n) notifyDropped('chats', n); };
	chats.messenger.on('dropped', chatsDropped);
	chatsDropped();

	// Schule: shown while the server lists the plugin; its toasts open the page.
	school = SchoolService ? new SchoolService({
		apiClient, log,
		notificationCenter: notifications?.notificationCenter,
		pushClient: notifications?.pushClient,
	}) : null;

	// Vault: shown while the server lists the plugin. Keys and decrypted entries
	// stay in this process while unlocked; the offline copy is ciphertext only;
	// "Angemeldet bleiben" keeps the user key under DPAPI (safeStorage);
	// "Mit Windows Hello entsperren" wraps it under a Windows Hello signature
	// (core services/windows-hello.js, WinRT via koffi; core docs/vault.md).
	vault = VaultService ? new VaultService({
		apiClient,
		dir: path.join(app.getPath('userData'), 'vault'),
		protect: VaultService.safeStorageProtect(safeStorage),
		clipboard,
		notificationCenter: notifications?.notificationCenter,
		pushClient: notifications?.pushClient,
		powerMonitor,
		hello: windowsHello ? windowsHello.createWindowsHello({ log }) : null,
		helloName: 'GateControl Community Vault',
		// „Verschlüsselt sichern …“: the Save dialog
		dialog,
		getMainWindow: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null),
		log,
	}) : null;
	vaultQuick = vault && setupVaultQuick ? setupVaultQuick({
		BrowserWindow, globalShortcut, screen, ipcMain: electronIpc, vault, log,
		preload: path.join(__dirname, 'vault-quick-preload.js'),
		html: path.join(__dirname, '..', 'renderer', 'vault-quick.html'),
		getTheme: () => resolvedAppTheme(),
		getLocale: () => getLocale(),
		isMainVisible: () => !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized(),
	}) : null;
	// E2E runs open the quick search without the global shortcut.
	if (e2e) e2e.vaultQuick = vaultQuick;

	// GateDrop: shown while the server lists the plugin; receives into
	// Downloads\GateControl, listens on TCP 47731 in private networks.
	gatedrop = GateDropService && setupGateDrop ? setupGateDrop({
		app, store, log, apiClient, notifications,
		GateDropService, gatedropShell,
		// Windows Firewall check / repair of the inbound rule (not in e2e runs:
		// they must not touch the firewall of the test machine).
		firewall: e2e ? null : system.gatedrop,
		shell, clipboard, dialog, t,
		protocol: 'gatecontrol-community',
		toastImagePath: path.join(RESOURCES_PATH, 'icons', 'app-icon.png'),
		showWindow: () => showWindow(),
		getMainWindow: () => mainWindow,
		// E2E runs must not touch the SendTo folder of the test machine.
		manageShortcut: !e2e,
		onChange: () => updateTray(trayState),
	}) : null;

	// DNS-Schutz: the card and the tray entries exist only while the server reports a DNS protection. The tray
	// follows what its entries show (not every answer: an open menu is left alone); a filter that fails is
	// announced here (the plugin tells only admins).
	quickActions = QuickActionsService ? new QuickActionsService({ apiClient, log, getLocale: () => getLocale() }) : null;
	dnsProtect = DnsProtectService ? new DnsProtectService({
		apiClient, log,
		pushClient: notifications?.pushClient,
		getLocale: () => getLocale(),
	}) : null;
	if (dnsProtect) {
		dnsProtect.on('change', (snapshot) => {
			const key = JSON.stringify(dnsProtectUtil.dnsProtectMenuItems({ snapshot, t, locale: getLocale(), pause() {}, resume() {} }));
			if (key === dnsProtectTray) return;
			dnsProtectTray = key;
			updateTray(trayState);
		});
		dnsProtect.on('outage', () => notifications?.notify({
			title: t('dnsProtect.toast.outageTitle'),
			body: t('dnsProtect.toast.outageBody'),
			collapseKey: 'dns-protect',
			onClick: () => { showWindow(); mainWindow?.webContents.send('navigate', 'status'); },
		}));
	}

	// Last known policy first (works offline)
	await applyClientPolicy({ startup: true });

	connectionMonitor = new ConnectionMonitor({
		interval: store.get('app.checkInterval', 30) * 1000,
		apiClient,
		onDisconnect: handleDisconnect,
		isConnecting: () => flow.busy, // „Gerät gesperrt“ beendet auch ein laufendes Verbinden
		onPeerDisabled: async (peerInfo) => {
			log.warn(`Peer disabled on server (id: ${peerInfo?.id}, name: ${peerInfo?.name}) — disconnecting`);
			await disconnectTunnel();
			showNotification(t('notify.disconnected'), t('notify.peerDisabled'), { collapseKey: 'tunnel', force: true });
		},
		onStats: (stats) => {
			const now = Date.now();
			if (tunnelState._lastStatsTime && stats.rxBytes !== undefined) {
				const dt = (now - tunnelState._lastStatsTime) / 1000;
				if (dt > 0) {
					stats.rxSpeed = Math.max(0, ((stats.rxBytes || 0) - (tunnelState.rxBytes || 0)) / dt);
					stats.txSpeed = Math.max(0, ((stats.txBytes || 0) - (tunnelState.txBytes || 0)) / dt);
				}
			}
			tunnelState = { ...tunnelState, ...stats, _lastStatsTime: now };
			const trayState = tunnelState.connected ? 'connected' : 'disconnected';
			updateTray(trayState);
			broadcastState(trayState);
		},
		// Admin asked for a support bundle → ask the user (core sender).
		onSupportBundleRequest: (request) => supportBundle?.onServerRequest(request),
		wgService,
		log,
	});

	// Control events of the push stream (core PushControl): policy changes,
	// support-bundle requests, peer disabled and config changes arrive by push;
	// the policy, peer-info and config polls stay as the fallback (stretched
	// to 30 / 15 / 30 min while the stream delivers them).
	notifications.attachControl({
		PushControl,
		clientPolicy,
		connectionMonitor,
		onConfigChanged: () => checkConfigNow(),
		onModeChange: () => { if (configPollTimer) scheduleConfigPoll(); },
	});

	const savedLocale = store.get('app.locale');
	if (savedLocale) {
		setLocale(savedLocale);
	} else {
		setLocale(resolveLocale(app.getLocale()));
	}
}

/** Verbindet die App nach dem Start von selbst? Nach einem Update wie davor, nach einem Absturz mit Sperre, sonst wie eingestellt; die Richtlinie geht vor. */
const connectsAtStart = () => !!crashBack || afterUpdate.connectsAtStart(beforeUpdate, {
	autoConnect: store.get('tunnel.autoConnect', true),
	forced: clientPolicy.getPolicy().autoConnect !== 'user',
});

// ── Start ────────────────────────────────────────────────────
let blocking = Promise.resolve(); // der Kill-Switch sperrt beim Start
const startGuard = createStartGuard({
	store,
	log,
	free: async () => {
		const policy = clientPolicy ? clientPolicy.getPolicy() : clientPolicyUtil.normalizePolicy(store.get('policy')?.policy);
		// Scheitern schon die Dienste, kann noch die Sperre eines Absturzes stehen
		const ks = killSwitch || new KillSwitchControl(createSystem({ log, edition: 'community' }).killSwitch);
		if (policy.killSwitch === 'required') return ks.enabled || await ks.isActive() ? 'required' : 'free';
		await ks.recoverStaleState({ keepActive: false });
		await ks.disable();
		return ks.why === OTHER ? 'other' : 'free';
	},
	ask: async (err) => {
		await Promise.race([blocking, new Promise((r) => { setTimeout(r, 15000); })]); // vielleicht fängt es gerade erst an zu sperren
		if (!killSwitch?.enabled && !blockedBefore()) return null;
		if (!askToFree(err)) return 'kept';
		store.set('tunnel.killSwitchPaused', true);
		rememberFreed(Date.now());
		const ks = killSwitch || new KillSwitchControl(createSystem({ log, edition: 'community' }).killSwitch);
		await ks.recoverStaleState({ keepActive: false });
		await ks.disable();
		if (ks.why === OTHER) dialog.showErrorBox('GateControl Community', t('ui.killswitch.otherBlocks')); // die andere App sperrt weiter
		return 'free';
	},
	tell: ({ err, internet }) => dialog.showErrorBox(t('ui.start.failed'), `${err.message}\n\n${t(`ui.start.internet.${internet}`)}\n\n${t('ui.start.again')}`),
	end: () => app.exit(1),
});
const startBroke = (err) => { startGuard.fail(err instanceof Error ? err : new Error(String(err))); };
process.on('uncaughtException', startBroke);
/** Das Fenster ist da (oder jemand beendet die App): Ab jetzt ist zu sehen, was ist. */
function startIsOver() {
	startGuard.over();
	process.off('uncaughtException', startBroke);
}

app.whenReady().then(async () => {
	app.setAppUserModelId('GateControl Client');
	log.info('GateControl Client wird gestartet...');
	beforeUpdate = afterUpdate.look(store, process.argv); // verworfen, sobald das Fenster steht

	await startGuard.must('Dienste', initServices);

	// Verbindet die App gleich selbst und ist der Kill-Switch gewünscht, sperrt er schon jetzt, mit der vorhandenen
	// Konfiguration. Reste eines Absturzes übernimmt er dabei, ohne dazwischen zu öffnen.
	// Sonst: Reste entfernen und die vorher gesicherte Firewall-Policy wiederherstellen (nach dem Start steht nie ein Tunnel).
	// Kam der letzte Start danach nicht bis zum Fenster, kommt diesmal erst das Fenster.
	let blocked = false;
	let windowFirst = false;
	// Auch ohne zu verbinden: Vor dem Update war vorgeschrieben gesperrt, und die Person hatte abgebrochen.
	const stayedBlocked = killSwitchRequired() && beforeUpdate?.blocking === true;
	const freedAt = blockExit.freedAt();
	if (freedAt && freedAt > (store.get('killSwitchFreedAt') || 0)) {
		const mine = blockedBefore(); // es war die Sperre dieser Person, nicht die einer anderen an diesem PC
		store.set('killSwitchFreedAt', freedAt);
		if (mine) {
			store.set('tunnel.killSwitchPaused', true);
			rememberFreed(freedAt);
		}
	}
	const withWindows = store.get('endedWithWindows') === true;
	store.delete('endedWithWindows');
	if (!beforeUpdate && require('fs').existsSync(WG_CONFIG_FILE) && blockedBefore({ withWindows, freedAt })) {
		log.warn('Die App endete, während der Kill-Switch sperrte: er sperrt weiter');
		crashBack = { failed: false };
		setTimeout(noVpnAfterCrash, 45000).unref?.();
	}
	if (killSwitchApplies() && (connectsAtStart() || stayedBlocked) && require('fs').existsSync(WG_CONFIG_FILE)) {
		windowFirst = !killSwitchRequired() && !startGuard.blocksNow(); // eine vorgeschriebene Sperre geht dafür nicht auf
		// Gescheitert: beim Verbinden noch einmal, dann wird es gesagt. Was ein Absturz vorgeschrieben gesperrt ließ, bleibt zu.
		if (!windowFirst) blocked = await startGuard.step('Kill-Switch', () => { const going = killSwitch.enable(); blocking = going.catch(() => {}); return going; }) !== 'failed' || killSwitchRequired();
	}
	// Nach einem Absturz mit Sperre geht jetzt nichts auf, um den Rest kümmert sich das Verbinden
	if (!blocked && !crashBack) await startGuard.step('Kill-Switch aufräumen', () => recoverKillSwitch({ killSwitch, store, wgService, log }));

	// RDP Allow mit der Einstellung abgleichen: verwaiste Regel entfernen,
	// aktive übernehmen bzw. wiederherstellen. Die alte gemeinsame Regel
	// GateControl_RDP_Allow_In_3389 entfernt der Core nur, wenn die
	// Pro-Edition weder installiert ist noch läuft.
	await startGuard.step('RDP-Freigabe', async () => {
		const rdpWanted = store.get('tunnel.rdpAllow', false);
		const rdpActive = await rdpAllow.reconcile({ wanted: rdpWanted });
		if (rdpWanted && !rdpActive) store.set('tunnel.rdpAllow', false);
	});

	// Updater before the IPC handlers: update:check and the post-setup
	// updater.configure() need it (started further below).
	updater = new UpdateControl(system.update, { log });

	// IPC Handler registrieren (from core)
	const ipcCtx = {
		shell,
		openedDir: openedDirOf,
		app,
		dialog,
		getMainWindow: () => mainWindow,
		store,
		wgService,
		apiClient,
		killSwitch,
		clientPolicy,
		getUpdater: () => updater,
		log,
		connectTunnel,
		disconnectTunnel,
		toggleKillSwitch,
		toggleRdpAllow,
		installUpdate,
		// portal:open, optionally { next: '/portal#<tab>' } (validated by core)
		openPortal: (opts) => openPortalSafe(opts),
		getTunnelState: () => tunnelState,
		wgConfigFile: WG_CONFIG_FILE,
		edition: 'community',
		// an einem anderen Server eingerichtet: Ein Tunnel, der steht oder entsteht, gehört zum alten
		onServerChanged: () => (flow.busy || flow.up || autoConnect.active ? restartTunnel() : undefined),
		// requireAdministrator: the Run key does not start elevated apps → Task Scheduler.
		overrides: {
			'tunnel:reconnect': () => restartTunnel(),
			'tunnel:status': () => connectionState(tunnelStatus()),
			'autostart:state': () => ({ available: autostartAvailable() }),
			'autostart:set': async (_, enabled) => {
				enabled = enabled === true;
				try {
					await setAutostart(enabled);
				} catch (err) {
					log.error('Autostart configuration failed:', err.message);
				}
				store.set('app.startWithWindows', enabled);
				return enabled;
			},
		},
		// notify:* channels + events, reset on server:setup (core, opt-in)
		notificationCenter: notifications?.notificationCenter,
		// chat:* channels + events, reset on server:setup (core, opt-in)
		messenger: chats?.messenger,
		chatNotifier: chats?.chatNotifier,
		// school:* channels + events, reset on server:setup (core, opt-in)
		school,
		// vault:* channels + events, reset on server:setup (core, opt-in)
		vault,
		// gatedrop:* channels + events, reset on server:setup (core, opt-in)
		gatedrop: gatedrop?.service,
		gatedropExplorer: gatedrop?.explorer,
		// dnsprotect:* channels + event, reset on server:setup (core, opt-in)
		dnsProtect,
		// quickactions:* channels (Schnellaktionen der Plugins), reset on server:setup (core, opt-in)
		quickActions,
		// Result of a bundle the admin requested (the button shows its own status).
		onSupportResult: (res) => {
			if (!res || res.cancelled) return;
			showNotification(t('support.title'), res.success ? t('support.success') : res.error, { force: true });
		},
	};
	// One sender for the Settings button and admin requests (connection monitor).
	// The bundle carries the short device ID (client.deviceId) for the admin.
	supportBundle = createSupportBundleSender(ipcCtx, {
		collect: withDeviceId(collectSupportBundle, () => shortDeviceId(getMachineFingerprint, log)),
	});
	registerBaseHandlers(electronIpc, { ...ipcCtx, supportBundle, alsoFrom: (channel) => vaultQuick?.windowFor(channel) || null });
	const ipcMain = guardIpc(electronIpc, () => mainWindow, { log });

	// Geräte-ID für Einstellungen → Über: nur die Kurzform (erste 8 Hex des
	// Machine-Fingerprints, wie auf der Benutzer-Seite des Servers), nie der
	// volle Wert. null = nicht verfügbar.
	// nach einem Absturz: kein VPN, und der Kill-Switch sperrt
	ipcMain.handle('tunnel:free-internet', () => freeInternet());
	ipcMain.handle('app:device-id', () => shortDeviceId(getMachineFingerprint, log));

	// Fenster maximieren/wiederherstellen (eigene Titelleiste)
	ipcMain.on('window:toggle-maximize', () => {
		if (!mainWindow) return;
		if (mainWindow.isMaximized()) mainWindow.unmaximize();
		else mainWindow.maximize();
	});

	// Locale IPC Handler
	ipcMain.handle('locale:set', (_, locale) => {
		setLocale(locale);
		store.set('app.locale', getLocale());
		updateTray(trayState);
		mainWindow?.webContents.send('locale:changed', getLocale());
	});
	ipcMain.handle('locale:get', () => getLocale());

	// Tray
	tray = new Tray(getIcon('disconnected'));
	tray.on('double-click', () => showWindow());
	updateTray('disconnected');

	// Fenster
	createWindow();
	const windowLoaded = new Promise((resolve) => { mainWindow.webContents.once('did-finish-load', resolve); });
	powerMonitor.on('resume', () => flow.wake());
	windowLoaded.then(() => {
		startIsOver();
		afterUpdate.forget(store);
		blockExit.wanted(store.get('tunnel.killSwitch', false) === true);
	});

	// Push stream (no-op while switched off or without a server).
	notifications.start();
	// Started by a toast button while the app was not running: the URL is in
	// argv; its one-time token is unknown to this process, so the inbox opens.
	if (notifications.handleArgv(process.argv)) log.info('Started from a notification');
	// Chats: availability check, live events, chat toasts.
	chats.start();
	// Schule: availability check, push → page.
	school?.start();
	// Vault: availability, sync, auto-lock; Strg+Alt+P while the server offers it.
	vault?.start();
	vaultQuick?.start();
	// GateDrop: availability, presence, LAN listener; started by
	// "Senden an → GateDrop" → the send dialog opens once the window is ready.
	gatedrop?.start();
	// DNS-Schutz: does the server report one? Its state for the card and the tray.
	dnsProtect?.start();
	if (gatedrop?.handleArgv(process.argv)) log.info('Started from "Senden an → GateDrop"');

	// Ask the server for the current client policy (also polled, and on
	// every heartbeat/permissions answer with a new policyVersion).
	clientPolicy.start();

	// Always-on policy: bring the tunnel back when it is down (e.g. after the
	// reconnect loop gave up). Checked once a minute.
	setInterval(() => {
		if (clientPolicy.getPolicy().autoConnect !== 'always_on') return;
		if (tunnelState.connected || flow.busy || autoConnect.active) return;
		if (!store.get('server.url', '')) return;
		log.info('Always-on policy: tunnel is down, reconnecting');
		autoConnect.run().catch(() => {});
	}, 60 * 1000).unref?.();

	// Auto-Connect; nach einem Update wie davor
	if (connectsAtStart()) {
		const configExists = require('fs').existsSync(WG_CONFIG_FILE);
		const hasServer = store.get('server.url', '') !== '';

		if (configExists || hasServer) {
			log.info('Auto-Connect aktiv, verbinde...');
			const { stops } = flow;
			if (windowFirst) {
				showWindow();
				await startGuard.step('Fenster', () => windowLoaded);
				showNotification(t('killswitch.label'), t('ui.start.blockedLater'), { force: true });
			}
			// inzwischen getrennt, ausgeschaltet oder beendet: nicht mehr
			if (flow.stops === stops && !app.isQuitting && connectsAtStart()) autoConnect.run({ keep: !!beforeUpdate || !!crashBack }).catch(() => {});
		} else {
			log.info('Keine Konfiguration vorhanden, überspringe Auto-Connect');
			showWindow();
		}
	}

	// Config-Polling (fallback; config_changed by push checks right away)
	if (store.get('server.url', '')) scheduleConfigPoll();

	// Auto-Update. Mandatory updates (server: below the minimum version) are
	// never installed automatically: the installer ends the app and the
	// tunnel, so the user starts it (banner, sidebar card, tray). The notice
	// cannot be dismissed and is shown again on every start while required.
	updater.start((release) => {
		pendingUpdate = release;
		log.info(`Update bereit: v${release.version}${release.mandatory ? ' (Pflicht-Update)' : ''}`);
		updateTray(trayState);
		showUpdateNotification(release);
	}, {
		onPolicyChange: (policy) => {
			// there is an update, but it cannot be loaded: no silent end in the log
			if (policy.problem) showNotification(t('update.installFailed'), t(`update.installError.${policy.problem}`), { collapseKey: 'update', force: true });
			mainWindow?.webContents.send('update:policy', policy);
			updateTray(trayState);
			if (policy.mandatory && pendingUpdate) {
				notifyMandatoryUpdate({ version: policy.version, minVersion: policy.minVersion });
			}
		},
	});

	// Autostart mit Windows abgleichen (Taskplaner; nicht im E2E-Test): an →
	// Aufgabe anlegen/ersetzen, alten Run-Key-Eintrag entfernen; aus → beides
	// entfernen.
	const autostartOn = store.get('app.startWithWindows', true) && clientPolicy.getPolicy().autostart !== 'forbidden';
	setAutostart(autostartOn).catch((err) => log.warn('Autostart sync failed:', err.message));

	log.info('GateControl Client bereit');
}).catch(startBroke);

// A second start (shortcut, autostart, or a toast button: <protocol>://notify/…)
// only brings this instance to the front or performs the toast action.
app.on('second-instance', (_event, argv) => {
	// "Senden an → GateDrop" (Explorer): open the send dialog with the files.
	if (gatedrop?.handleArgv(argv)) return;
	if (notifications?.handleArgv(argv)) return;
	showWindow();
});

app.on('window-all-closed', (e) => {
	e.preventDefault();
});

/** Warten, aber nicht länger als ms. */
async function withTimeout(promise, ms) {
	let timer;
	await Promise.race([promise, new Promise((r) => { timer = setTimeout(r, ms); })]);
	clearTimeout(timer);
}

async function releaseTunnel() {
	// Hängt ein Schritt davor, bleibt dem Kill-Switch noch Zeit: Sonst wäre der PC bis zum nächsten Start gesperrt.
	const busy = tunnelState.connected || flow.busy || autoConnect.active;
	if (busy) await withTimeout(disconnectTunnel(), 8000);
	// Remove the firewall rules for this session only; the kill-switch
	// preference stays on and is applied again on the next connect.
	if (killSwitch && (killSwitch.enabled || busy)) {
		try {
			await killSwitch.disable();
		} catch (err) {
			// Zustand bleibt gespeichert — der nächste Start räumt auf
			log.error('Kill-Switch konnte beim Beenden nicht deaktiviert werden:', err.message);
		}
	}
}

async function releaseRdp() {
	if (!rdpAllow?.enabled) return;
	try {
		await rdpAllow.disable();
		store.set('tunnel.rdpAllow', false);
	} catch { /* der nächste Start räumt auf */ }
}

async function quitApp() {
	app.isQuitting = true;

	updater?.stop();

	// Close the push stream (flushes pending delivery confirmations).
	notifications?.stop();
	// Chats: save the cache, leave the open chat.
	chats?.stop();
	school?.stop();
	// Vault: forget the keys, stop timers, release Strg+Alt+P.
	vaultQuick?.stop();
	vault?.lock('quit');
	vault?.stop();
	// GateDrop: LAN listener and timers.
	gatedrop?.stop();
	dnsProtect?.stop();

	// Höchstens 15 s für alles zusammen: Beenden geht immer, der nächste Start räumt auf
	await withTimeout(Promise.all([releaseTunnel(), releaseRdp()]), 15000);

	tray?.destroy();
	app.quit();
}

app.on('before-quit', async () => {
	app.isQuitting = true;
	startIsOver();
	store.set('endedWithWindows', true); // kein Absturz, auch wenn noch gesperrt ist
	// Quit without quitApp() (e.g. Windows shutdown): close the push stream too.
	notifications?.stop();
	chats?.stop();
	school?.stop();
	vaultQuick?.stop();
	vault?.lock('quit');
	vault?.stop();
	gatedrop?.stop();
	dnsProtect?.stop();
});
