/**
 * Autostart with Windows (Community).
 *
 * The app runs with requireAdministrator, and Windows does not start
 * elevated programs from the Run key (login items) — the old autostart via
 * app.setLoginItemSettings never started the app. It is a Task Scheduler
 * task with a logon trigger now, like Pro. The task comes from a task XML
 * (core utils/autostart-task): no 3-day execution time limit, starts and
 * keeps running on battery, normal priority, elevated, 10 s after logon.
 *
 * Called on every start: autostart on → the task is created / replaced
 * (/F) and the old Run-key entry removed; autostart off → task and Run-key
 * entry are removed. Installations with the old Run-key autostart get the
 * task on their next start or update.
 */

'use strict';

const { systemExe } = require('@gatecontrol/client-core/src/utils/windows-paths');

const AUTOSTART_TASK = 'GateControlCommunityAutostart';
// As the Run-key entry had it (the app starts in the tray per app.startMinimized).
const AUTOSTART_ARGS = Object.freeze(['--minimized']);

/**
 * @param {object} o
 * @param {object} o.autostartTask - core utils/autostart-task
 * @param {(file: string, args: string[], opts?: object) => Promise<any>} o.execFile
 * @param {() => string} o.getExePath - app.getPath('exe')
 * @param {() => void} o.removeLoginItem - removes the old Run-key entry
 * @param {() => boolean} [o.installed] - false: the portable app, which has no autostart
 * @param {(file: string) => boolean} [o.isInstalledExe] - tests
 * @param {() => string} [o.folder] - where the task XML goes for a moment (tests; else %ProgramData%, asked from Windows)
 * @param {NodeJS.ProcessEnv} [o.env]
 * @param {object} o.log
 * @returns {(enabled: boolean) => Promise<void>}
 */
function createAutostart(o) {
	const env = o.env || process.env;
	const run = (file, args) => o.execFile(file, args, { windowsHide: true });

	function removeLoginItem() {
		try {
			o.removeLoginItem();
		} catch (err) {
			o.log.warn(`Autostart: removing the old Run-key entry failed: ${err && err.message}`);
		}
	}

	async function taskExists() {
		try {
			await run(systemExe('schtasks'), ['/Query', '/TN', AUTOSTART_TASK]);
			return true;
		} catch {
			return false;
		}
	}

	return async function setAutostartTask(enabled) {
		// the portable app: none, and one it made earlier goes
		if (o.installed && !o.installed()) {
			removeLoginItem();
			if (await o.autostartTask.removePortableTask({ taskName: AUTOSTART_TASK, execFile: run, installed: o.isInstalledExe })) o.log.info('Autostart removed (portable app)');
			return;
		}
		if (enabled) {
			const exePath = o.getExePath();
			const mode = await o.autostartTask.registerAutostartTask({
				taskName: AUTOSTART_TASK,
				command: exePath,
				args: [...AUTOSTART_ARGS],
				userId: o.autostartTask.currentUserId(env),
				description: 'Starts GateControl Community Client when you sign in to Windows.',
				folder: o.folder,
				execFile: run,
				log: o.log,
			});
			// Only once the task exists: the Run-key entry is the old autostart.
			removeLoginItem();
			o.log.info(`Autostart enabled: ${exePath} (task ${mode})`);
		} else {
			removeLoginItem();
			if (await taskExists()) {
				await run(systemExe('schtasks'), o.autostartTask.schtasksDeleteArgs(AUTOSTART_TASK));
				o.log.info('Autostart disabled');
			}
		}
	};
}

module.exports = { createAutostart, AUTOSTART_TASK, AUTOSTART_ARGS };
